import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ApplicationError, jsonSafeParse } from '@pkg/shared/common';
import { createClient } from 'redis';

import { type IncrementWithBlockResult, KV_STORE_MODULE_OPTIONS, type KvAdapter, type KvConditionalSet, type KvStoreModuleOptions } from '#kv-store/kv-store.interface';

const INCREMENT_WITH_BLOCK_SCRIPT = `
redis.replicate_commands()
if redis.call('EXISTS', KEYS[2]) == 1 then
  local blockTtl = math.max(0, redis.call('PTTL', KEYS[2]))
  return { tonumber(ARGV[2]) + 1, blockTtl, 1, blockTtl }
end

local now = redis.call('TIME')
local nowMilliseconds = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', nowMilliseconds - ttl)
local current = redis.call('ZCARD', KEYS[1])
local member = tostring(nowMilliseconds) .. ':' .. tostring(current + 1)
redis.call('ZADD', KEYS[1], nowMilliseconds, member)
current = current + 1
redis.call('PEXPIRE', KEYS[1], ttl)
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local timeToExpire = math.max(0, tonumber(oldest[2]) + ttl - nowMilliseconds)
if current > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], 1, 'PX', ARGV[3])
  redis.call('DEL', KEYS[1])
  return { current, timeToExpire, 1, tonumber(ARGV[3]) }
end
return { current, timeToExpire, 0, 0 }
`;

const HASH_SET_WITH_TTL_SCRIPT = `
local existed = redis.call('EXISTS', KEYS[1]) == 1
local added = redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
local ttl = redis.call('TTL', KEYS[1])
local requestedTtl = math.max(1, tonumber(ARGV[3]))
if not existed or ttl == -1 or (ttl >= 0 and ttl < requestedTtl) then
  redis.call('EXPIRE', KEYS[1], requestedTtl)
end
return added
`;

const HASH_DELETE_IF_KEY_VALUE_SCRIPT = `
local current = redis.call('GET', KEYS[2])
if ARGV[1] == 'missing' then
  if current then return 0 end
elseif current ~= ARGV[2] then
  return 0
end
return redis.call('HDEL', KEYS[1], ARGV[3])
`;
const SET_IF_VALUES_SCRIPT = `
for i = 1, #KEYS do
  local marker = ARGV[(i - 1) * 4 + 1]
  if marker == 'missing' then
    if redis.call('EXISTS', KEYS[i]) == 1 then return 0 end
  elseif redis.call('GET', KEYS[i]) ~= ARGV[(i - 1) * 4 + 2] then
    return 0
  end
end
for i = 1, #KEYS do
  redis.call('SET', KEYS[i], ARGV[(i - 1) * 4 + 3], 'EX', ARGV[(i - 1) * 4 + 4])
end
return 1
`;

@Injectable()
export class RedisAdapter implements KvAdapter, OnModuleInit, OnModuleDestroy {
  readonly name = 'redis';
  private readonly logger = new Logger(RedisAdapter.name);
  private client: ReturnType<typeof createClient> | null = null;

  constructor(
    @Inject(KV_STORE_MODULE_OPTIONS)
    private readonly options: KvStoreModuleOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.client?.isOpen) return;
    if (!this.options.redis) {
      throw new ApplicationError({ code: 'INTERNAL_SERVER_ERROR', status: HttpStatus.INTERNAL_SERVER_ERROR });
    }

    const client = createClient(this.options.redis);
    this.client = client;

    client.on('error', (err) => {
      this.logger.error(`[Redis] Connection error. Error type: ${errorType(err)}`);
    });

    try {
      await client.connect();
      this.logger.log('[Redis] Connected successfully.');
    }
    catch (err) {
      this.client = null;
      try {
        client.destroy();
      }
      catch (cleanupError) {
        this.logger.error(`[Redis] Failed to destroy client after connection failure. Error type: ${errorType(cleanupError)}`);
      }
      this.logger.error(`[Redis] Failed to connect. Error type: ${errorType(err)}`);
      throw err;
    }
  }

  async onModuleDestroy(): Promise<void> {
    const client = this.client;
    this.client = null;

    if (client?.isOpen) {
      try {
        await client.quit();
        this.logger.log('[Redis] Connection closed gracefully.');
      }
      catch (err) {
        this.logger.error(`[Redis] Error closing connection. Error type: ${errorType(err)}`);
        try {
          client.destroy();
        }
        catch (cleanupError) {
          this.logger.error(`[Redis] Failed to destroy client after close failure. Error type: ${errorType(cleanupError)}`);
        }
      }
    }
  }

  async get<T = string>(key: string): Promise<T | null> {
    const val = await mapRedisError(this.getReadyClient().get(key));
    if (!val) return null;
    return this.deserialize<T>(val);
  }

  async getAndDelete<T = string>(key: string): Promise<T | null> {
    const val = await mapRedisError(this.getReadyClient().getDel(key));
    if (!val) return null;
    return this.deserialize<T>(val);
  }

  async move<T = string>(sourceKey: string, destinationKey: string): Promise<T | null> {
    const value = await mapRedisError(this.getReadyClient().eval(
      'local value = redis.call("GET", KEYS[1]); if not value then return false end; if KEYS[1] ~= KEYS[2] then redis.call("RENAME", KEYS[1], KEYS[2]) end; return value',
      { keys: [sourceKey, destinationKey], arguments: [] },
    ));
    return typeof value === 'string' ? this.deserialize<T>(value) : null;
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const client = this.getReadyClient();
    const serialized = this.serialize(value);
    if (ttlSeconds && ttlSeconds > 0) {
      await mapRedisError(client.set(key, serialized, { EX: ttlSeconds }));
    }
    else {
      await mapRedisError(client.set(key, serialized));
    }
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const result = await mapRedisError(this.getReadyClient().set(key, this.serialize(value), {
      EX: Math.max(1, ttlSeconds),
      NX: true,
    }));
    return result === 'OK';
  }

  async setIfValue(key: string, expectedValue: string, value: string, ttlSeconds: number): Promise<boolean> {
    const result = await mapRedisError(this.getReadyClient().eval(
      'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[3]) else return false end',
      { keys: [key], arguments: [this.serialize(expectedValue), this.serialize(value), String(Math.max(1, ttlSeconds))] },
    ));
    return result === 'OK';
  }

  async setIfValues(operations: KvConditionalSet[]): Promise<boolean> {
    if (operations.length === 0) return true;
    const arguments_ = operations.flatMap(({ expectedValue, value, ttlSeconds }) => [
      expectedValue === null ? 'missing' : 'value',
      expectedValue === null ? '' : this.serialize(expectedValue),
      this.serialize(value),
      String(Math.max(1, ttlSeconds)),
    ]);
    const result = await mapRedisError(this.getReadyClient().eval(
      SET_IF_VALUES_SCRIPT,
      { keys: operations.map(({ key }) => key), arguments: arguments_ },
    ));
    return result === 1;
  }

  async setOrThrow(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const result = await mapRedisError(this.getReadyClient().set(key, this.serialize(value), {
      ...(ttlSeconds && ttlSeconds > 0 ? { EX: ttlSeconds } : {}),
      NX: true,
    }));
    if (result !== 'OK') {
      throw new ApplicationError({ code: 'CONFLICT', status: HttpStatus.CONFLICT });
    }
  }

  async del(key: string): Promise<void> {
    await mapRedisError(this.getReadyClient().del(key));
  }

  async delIfValue(key: string, value: string): Promise<boolean> {
    const result = await mapRedisError(this.getReadyClient().eval(
      'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end',
      { keys: [key], arguments: [this.serialize(value)] },
    ));
    return result === 1;
  }

  async increment(key: string): Promise<number> {
    return mapRedisError(this.getReadyClient().incr(key));
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    return (await mapRedisError(this.getReadyClient().expire(key, Math.max(1, ttlSeconds)))) === 1;
  }

  async getTtlSeconds(key: string): Promise<number | null> {
    const ttl = await mapRedisError(this.getReadyClient().ttl(key));
    return ttl < 0 ? null : ttl;
  }

  async incrementWithBlock(counterKey: string, blockKey: string, ttlMilliseconds: number, limit: number, blockDurationMilliseconds: number): Promise<IncrementWithBlockResult> {
    const result = await mapRedisError(this.getReadyClient().eval(INCREMENT_WITH_BLOCK_SCRIPT, {
      keys: [counterKey, blockKey],
      arguments: [String(Math.max(1, Math.floor(ttlMilliseconds))), String(limit), String(Math.max(1, Math.floor(blockDurationMilliseconds)))],
    })) as number[];
    return {
      value: Number(result[0]),
      remainingTtlMilliseconds: Number(result[1]),
      blocked: Number(result[2]) === 1,
      blockedTtlMilliseconds: Number(result[3]),
    };
  }

  async exists(key: string): Promise<boolean> {
    const count = await mapRedisError(this.getReadyClient().exists(key));
    return count > 0;
  }

  async hSet(key: string, fieldOrRecord: string | Record<string, string>, value?: string): Promise<number> {
    const client = this.getReadyClient();
    if (typeof fieldOrRecord === 'object') {
      return mapRedisError(client.hSet(key, fieldOrRecord));
    }
    return mapRedisError(client.hSet(key, fieldOrRecord, value ?? ''));
  }

  async hSetAndExtendTtl(key: string, field: string, value: string, ttlSeconds: number): Promise<number> {
    const added = await mapRedisError(this.getReadyClient().eval(HASH_SET_WITH_TTL_SCRIPT, {
      keys: [key],
      arguments: [field, value, String(Math.max(1, Math.floor(ttlSeconds)))],
    }));
    return Number(added);
  }

  async hGetAll(key: string): Promise<Record<string, string>> {
    return mapRedisError(this.getReadyClient().hGetAll(key));
  }

  async hDel(key: string, field: string): Promise<void> {
    await mapRedisError(this.getReadyClient().hDel(key, field));
  }

  async hDelIfKeyValue(key: string, field: string, conditionKey: string, expectedValue: string | null): Promise<boolean> {
    const expectedMarker = expectedValue === null ? 'missing' : 'value';
    const expectedSerialized = expectedValue === null ? '' : this.serialize(expectedValue);
    const result = await mapRedisError(this.getReadyClient().eval(HASH_DELETE_IF_KEY_VALUE_SCRIPT, {
      keys: [key, conditionKey],
      arguments: [expectedMarker, expectedSerialized, field],
    }));
    return Number(result) === 1;
  }

  async ping(): Promise<boolean> {
    try {
      const client = this.getReadyClient();
      const res = await client.ping();
      return res === 'PONG';
    }
    catch {
      return false;
    }
  }

  private serialize(value: unknown): string {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    }
    return serialized;
  }

  private deserialize<T>(value: string): T | null {
    return jsonSafeParse<T>(value);
  }

  private getReadyClient(): ReturnType<typeof createClient> {
    const client = this.client;
    if (!client?.isReady) {
      throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    }
    return client;
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function mapRedisError<T>(operation: Promise<T>): Promise<T> {
  return operation.catch((error: unknown) => {
    if (isRedisUnavailableError(error)) {
      throw ApplicationError.from(error, {
        code: 'INTERNAL_SERVICE_UNAVAILABLE',
        status: HttpStatus.SERVICE_UNAVAILABLE,
      });
    }
    throw error;
  });
}

function isRedisUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/\bOOM\b|used memory.*maxmemory/i.test(error.message)) return true;
  if (/^(LOADING|MASTERDOWN|CLUSTERDOWN|TRYAGAIN)\b/i.test(error.message)) return true;

  const errorCode = 'code' in error && typeof error.code === 'string' ? error.code : '';
  return [
    'AbortError',
    'ClientClosedError',
    'ClientOfflineError',
    'CommandTimeoutDuringMaintenanceError',
    'ConnectionTimeoutError',
    'ReconnectStrategyError',
    'RootNodesUnavailableError',
    'SocketClosedUnexpectedlyError',
    'SocketTimeoutDuringMaintenanceError',
    'SocketTimeoutError',
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ETIMEDOUT',
    'EPIPE',
  ].includes(error.name) || [
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ETIMEDOUT',
    'EPIPE',
  ].includes(errorCode);
}
