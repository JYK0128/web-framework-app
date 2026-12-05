import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';
import { ApplicationError } from '@pkg/shared/common';
import { createClient, type RedisClientOptions } from 'redis';
import { z } from 'zod';

import type { BrokerAdapter, BrokerConsumerOptions, BrokerListener } from '#event-broker/event-broker.interface';
import { getBrokerEventName } from '#event-broker/event-name';

export interface RedisStreamsAdapterOptions extends RedisClientOptions {
  stream: string
  maxLen: number
}

export const REDIS_STREAMS_ADAPTER_OPTIONS = Symbol('REDIS_STREAMS_ADAPTER_OPTIONS');
const STREAM_RETENTION_MILLISECONDS = 14 * 24 * 60 * 60 * 1_000;
const STREAM_TRIM_INTERVAL_MILLISECONDS = 10_000;
const CAPACITY_WARNING_INTERVAL_MILLISECONDS = 60_000;
const PENDING_GHOST_SCAN_BATCH_SIZE = 100;
const MAX_PENDING_GHOST_SCAN_BATCHES = 10;
const MAX_DELIVERY_ATTEMPTS = 10;
const APPEND_WITH_CAP_SCRIPT = `
local maxLen = tonumber(ARGV[1])
if redis.call('XLEN', KEYS[1]) >= maxLen then
  return 0
end
return redis.call('XADD', KEYS[1], '*', 'eventName', ARGV[2], 'payload', ARGV[3], 'publishedAt', ARGV[4])
`;
const RENEW_PENDING_ENTRY_SCRIPT = `
local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[2], ARGV[2], 1)
if #pending == 0 or pending[1][2] ~= ARGV[3] then
  return 0
end
return #redis.call('XCLAIM', KEYS[1], ARGV[1], ARGV[3], 0, ARGV[2], 'IDLE', 0, 'JUSTID')
`;
const DEAD_LETTER_PENDING_ENTRY_SCRIPT = `
local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[2], ARGV[2], 1)
if #pending == 0 or pending[1][2] ~= ARGV[3] then
  return {-1}
end
local deliveries = tonumber(pending[1][4])
if deliveries < tonumber(ARGV[4]) then
  return {0, deliveries}
end
local deadLetterId = redis.call('XADD', KEYS[2], 'MAXLEN', '~', ARGV[5], '*',
  'group', ARGV[1],
  'sourceStream', KEYS[1],
  'sourceId', ARGV[2],
  'eventName', ARGV[6],
  'payload', ARGV[7],
  'publishedAt', ARGV[8],
  'deadLetteredAt', ARGV[9],
  'errorType', ARGV[10])
local acknowledged = redis.call('XACK', KEYS[1], ARGV[1], ARGV[2])
return {1, deadLetterId, acknowledged, deliveries}
`;

@Injectable()
export class RedisStreamsAdapter implements BrokerAdapter, OnModuleInit, OnModuleDestroy {
  readonly name = 'redis-streams';

  private readonly logger = new Logger(RedisStreamsAdapter.name);
  private readonly subscriptions = new Set<() => Promise<void>>();
  private client: ReturnType<typeof createClient> | null = null;
  private trimTask: Promise<void> | null = null;
  private lastTrimAt = 0;
  private lastCapacityWarningAt = 0;

  constructor(
    @Inject(REDIS_STREAMS_ADAPTER_OPTIONS)
    private readonly options: RedisStreamsAdapterOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.client?.isOpen) return;
    if (!Number.isSafeInteger(this.options.maxLen) || this.options.maxLen <= 0) {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    }

    const client = createClient(this.options);
    client.on('error', (err) => {
      this.logger.error(`[Broker:redis-streams] Connection error. Type: ${errorType(err)}`);
    });

    try {
      await client.connect();
    }
    catch (error) {
      if (client.isOpen) {
        try {
          await client.quit();
        }
        catch (cleanupError) {
          this.logger.error(`[Broker:redis-streams] Failed to clean up after connection failure. Type: ${errorType(cleanupError)}`);
        }
      }
      throw error;
    }
    this.client = client;
    this.logger.log('[Broker:redis-streams] Connected successfully.');
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.subscriptions].map((stop) => stop()));
    if (!this.client?.isOpen) return;

    try {
      await this.client.quit();
      this.logger.log('[Broker:redis-streams] Connection closed gracefully.');
    }
    catch (err) {
      this.logger.error(`[Broker:redis-streams] Failed to disconnect gracefully. Type: ${errorType(err)}`);
    }
  }

  async publish<T extends IEvent>(event: T): Promise<void> {
    if (!this.client?.isOpen) {
      throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    }

    const entryData: Record<string, string> = {
      eventName: getBrokerEventName(event),
      payload: JSON.stringify(event),
      publishedAt: new Date().toISOString(),
    };

    let appended = await this.appendEvent(this.client, entryData);
    if (!appended) {
      await this.trimAcknowledgedEntries(this.client, true);
      appended = await this.appendEvent(this.client, entryData);
    }
    if (!appended) {
      if (Date.now() - this.lastCapacityWarningAt >= CAPACITY_WARNING_INTERVAL_MILLISECONDS) {
        this.lastCapacityWarningAt = Date.now();
        this.logger.warn(`[Broker:redis-streams] Stream ${this.options.stream} reached its ${this.options.maxLen}-entry capacity; new events are being backpressured.`);
      }
      throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    }
    await this.trimAcknowledgedEntries(this.client);
  }

  private async appendEvent(client: ReturnType<typeof createClient>, entry: Record<string, string>): Promise<boolean> {
    let result: unknown;
    try {
      result = await client.eval(APPEND_WITH_CAP_SCRIPT, {
        keys: [this.options.stream],
        arguments: [String(this.options.maxLen), entry.eventName, entry.payload, entry.publishedAt],
      });
    }
    catch (error) {
      if (error instanceof Error && /\bOOM\b|used memory.*maxmemory/i.test(error.message)) {
        throw ApplicationError.from(error, {
          code: 'INTERNAL_SERVICE_UNAVAILABLE',
          status: HttpStatus.SERVICE_UNAVAILABLE,
        });
      }
      throw error;
    }
    return result !== 0 && result !== '0';
  }

  async subscribe(eventName: string, listener: BrokerListener, options?: BrokerConsumerOptions): Promise<() => Promise<void>> {
    if (!options?.group) throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    if (!this.client?.isOpen) throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    const retryIdleMs = options.retryIdleMs ?? 30_000;
    if (!Number.isFinite(retryIdleMs) || retryIdleMs <= 0) throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    const client = this.client.duplicate();
    client.on('error', (error) => this.logger.error(`Redis Streams subscriber error. Type: ${errorType(error)}`));
    await client.connect();
    const group = `${options.group}:${eventName}`;
    const consumer = options.consumer ?? randomUUID();
    const heartbeatIntervalMs = Math.max(1, Math.floor(retryIdleMs / 3));
    try {
      await client.xGroupCreate(this.options.stream, group, '0', { MKSTREAM: true });
    }
    catch (error) {
      if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) {
        client.destroy();
        throw error;
      }
    }
    let stopped = false;
    let cursor = '0-0';
    const consume = async (entries: Array<{ id: string, message: Record<string, string> }>): Promise<void> => {
      for (const entry of entries) {
        if (stopped) return;
        const stopHeartbeat = this.keepPendingEntryAlive(client, group, consumer, entry.id, heartbeatIntervalMs);
        let deliveryFailed = false;
        let deliveryError: unknown;
        try {
          if (entry.message.eventName === eventName) {
            const payload: unknown = JSON.parse(entry.message.payload);
            await listener(payload);
          }
        }
        catch (error) {
          deliveryFailed = true;
          deliveryError = error;
        }
        try {
          if (deliveryFailed) {
            await this.handleFailedDelivery(client, group, consumer, entry, deliveryError, stopHeartbeat);
          }
          else if (await stopHeartbeat()) {
            try {
              await client.xAck(this.options.stream, group, entry.id);
            }
            catch (error) {
              this.logger.error(`[Broker:redis-streams] Event was handled but ACK failed; leaving entry pending. Event: ${entry.message.eventName}, Entry: ${entry.id}, Error type: ${errorType(error)}`);
            }
          }
          else {
            this.logger.warn(`[Broker:redis-streams] Skipping ACK after pending-entry ownership was lost. Entry: ${entry.id}`);
          }
        }
        finally {
          await stopHeartbeat();
        }
      }
    };
    const run = async (): Promise<void> => {
      while (!stopped) {
        try {
          const pending = await client.xAutoClaim(this.options.stream, group, consumer, retryIdleMs, cursor, { COUNT: 1 });
          cursor = pending.nextId;
          if (pending.deletedMessages?.length) {
            await client.xAck(this.options.stream, group, pending.deletedMessages);
            this.logger.warn(`[Broker:redis-streams] Cleared ${pending.deletedMessages.length} pending references to deleted entries from ${group}.`);
          }
          await consume(pending.messages.filter((entry): entry is NonNullable<typeof entry> => entry !== null));
          if (pending.messages.length) await this.trimAcknowledgedEntries(client);
          const batches = await client.xReadGroup(group, consumer, { key: this.options.stream, id: '>' }, { COUNT: 1, BLOCK: 1000 });
          const parsed = z.array(z.object({ messages: z.array(z.object({ id: z.string(), message: z.record(z.string(), z.string()) })) })).nullable().parse(batches);
          for (const batch of parsed ?? []) {
            await consume(batch.messages);
            if (batch.messages.length) await this.trimAcknowledgedEntries(client);
          }
        }
        catch (error) {
          if (stopped) return;
          this.logger.error(`Redis Streams consumer failed. Error type: ${errorType(error)}`);
          await delay(1000);
        }
      }
    };
    const task = run();
    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      this.subscriptions.delete(stop);
      if (client.isOpen) client.destroy();
      await task;
    };
    this.subscriptions.add(stop);
    return stop;
  }

  private async trimAcknowledgedEntries(client: ReturnType<typeof createClient>, force = false): Promise<void> {
    if (!force && Date.now() - this.lastTrimAt < STREAM_TRIM_INTERVAL_MILLISECONDS) return;
    if (this.trimTask) {
      await this.trimTask.catch(() => undefined);
      return;
    }
    this.lastTrimAt = Date.now();
    const task = this.trimStream(client);
    this.trimTask = task;
    try {
      await task;
    }
    catch (error) {
      this.logger.error(`[Broker:redis-streams] Failed to trim acknowledged entries. Type: ${errorType(error)}`);
    }
    finally {
      if (this.trimTask === task) this.trimTask = null;
    }
  }

  private async trimStream(client: ReturnType<typeof createClient>): Promise<void> {
    const groups = z.array(z.object({
      'name': z.string(),
      'pending': z.coerce.number().int().nonnegative(),
      'last-delivered-id': z.coerce.string(),
    })).parse(await client.xInfoGroups(this.options.stream));
    const [seconds, microseconds] = await client.time();
    const nowMilliseconds = BigInt(seconds) * 1_000n + BigInt(microseconds) / 1_000n;
    const retentionMilliseconds = nowMilliseconds > BigInt(STREAM_RETENTION_MILLISECONDS)
      ? nowMilliseconds - BigInt(STREAM_RETENTION_MILLISECONDS)
      : 0n;
    const retentionCutoffId = `${retentionMilliseconds}-0`;
    let safeTrimId: string | null = groups.length === 0 ? retentionCutoffId : null;
    for (const group of groups) {
      let groupSafeId = group['last-delivered-id'];
      if (group.pending > 0) {
        const earliestPendingId = await this.findEarliestPendingEntry(client, group.name);
        if (!earliestPendingId) return;
        groupSafeId = earliestPendingId;
      }
      if (groupSafeId === '0-0') return;
      if (safeTrimId === null || compareStreamIds(groupSafeId, safeTrimId) < 0) safeTrimId = groupSafeId;
    }

    if (safeTrimId) {
      const trimId = compareStreamIds(safeTrimId, retentionCutoffId) < 0 ? safeTrimId : retentionCutoffId;
      await client.xTrim(this.options.stream, 'MINID', trimId, { strategyModifier: '~' });
    }
  }

  private async findEarliestPendingEntry(client: ReturnType<typeof createClient>, group: string): Promise<string | null> {
    for (let batch = 0; batch < MAX_PENDING_GHOST_SCAN_BATCHES; batch++) {
      const pending = await client.xPendingRange(
        this.options.stream,
        group,
        '-',
        '+',
        PENDING_GHOST_SCAN_BATCH_SIZE,
      );
      if (pending.length === 0) return null;

      const entries = await Promise.all(pending.map(({ id }) => client.xRange(this.options.stream, id, id, { COUNT: 1 })));
      const deletedIds = pending.filter((_entry, index) => entries[index].length === 0).map(({ id }) => id);
      if (deletedIds.length) {
        await client.xAck(this.options.stream, group, deletedIds);
        this.logger.warn(`[Broker:redis-streams] Cleared ${deletedIds.length} pending references to deleted entries from ${group}.`);
      }

      const firstLiveIndex = entries.findIndex((matchingEntries) => matchingEntries.length > 0);
      if (firstLiveIndex >= 0) return pending[firstLiveIndex].id;
      if (pending.length < PENDING_GHOST_SCAN_BATCH_SIZE) return null;
    }
    return null;
  }

  private keepPendingEntryAlive(
    client: ReturnType<typeof createClient>,
    group: string,
    consumer: string,
    entryId: string,
    intervalMs: number,
  ): () => Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: Promise<void> | undefined;
    let stopped = false;
    let leaseValid = true;

    const renew = (): void => {
      heartbeat = client.eval(RENEW_PENDING_ENTRY_SCRIPT, {
        keys: [this.options.stream],
        arguments: [group, entryId, consumer],
      })
        .then((result) => {
          leaseValid = Number(result) === 1;
        })
        .catch((error: unknown) => {
          leaseValid = false;
          this.logger.warn(`[Broker:redis-streams] Pending-entry lease renewal failed. Entry: ${entryId}, Error type: ${errorType(error)}`);
        })
        .finally(() => {
          heartbeat = undefined;
          if (!stopped && leaseValid) {
            timer = setTimeout(renew, intervalMs);
            timer.unref();
          }
        });
    };

    timer = setTimeout(renew, intervalMs);
    timer.unref();

    return async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      await heartbeat;
      return leaseValid;
    };
  }

  private async deadLetterIfExhausted(
    client: ReturnType<typeof createClient>,
    group: string,
    consumer: string,
    entry: { id: string, message: Record<string, string> },
    error: unknown,
  ): Promise<{ state: 'pending', attempts: number } | { state: 'dead-lettered', attempts: number } | { state: 'ownership-lost' }> {
    const deadLetterStream = `${this.options.stream}:dead-letter:${createHash('sha256').update(group).digest('hex').slice(0, 16)}`;
    const result = await client.eval(DEAD_LETTER_PENDING_ENTRY_SCRIPT, {
      keys: [this.options.stream, deadLetterStream],
      arguments: [
        group,
        entry.id,
        consumer,
        String(MAX_DELIVERY_ATTEMPTS),
        String(this.options.maxLen),
        entry.message.eventName ?? '',
        entry.message.payload ?? '',
        entry.message.publishedAt ?? '',
        new Date().toISOString(),
        errorType(error),
      ],
    });
    if (!Array.isArray(result)) throw new Error('Redis returned an invalid dead-letter result');
    const state = Number(result[0]);
    if (state < 0) return { state: 'ownership-lost' };
    const attempts = Number(result[state === 1 ? 3 : 1]);
    if (!Number.isSafeInteger(attempts) || attempts <= 0) throw new Error('Redis returned an invalid delivery count');
    return state === 1 ? { state: 'dead-lettered', attempts } : { state: 'pending', attempts };
  }

  private async handleFailedDelivery(
    client: ReturnType<typeof createClient>,
    group: string,
    consumer: string,
    entry: { id: string, message: Record<string, string> },
    error: unknown,
    stopHeartbeat: () => Promise<boolean>,
  ): Promise<void> {
    if (!await stopHeartbeat()) {
      this.logger.warn(`[Broker:redis-streams] Failed event ownership was lost; leaving entry pending. Entry: ${entry.id}`);
      return;
    }

    const delivery = await this.deadLetterIfExhausted(client, group, consumer, entry, error);
    if (delivery.state === 'dead-lettered') {
      this.logger.error(`[Broker:redis-streams] Event moved to dead letter after ${delivery.attempts} deliveries. Event: ${entry.message.eventName}, Entry: ${entry.id}, Error type: ${errorType(error)}`);
    }
    else if (delivery.state === 'ownership-lost') {
      this.logger.warn(`[Broker:redis-streams] Failed event ownership was lost before dead-lettering. Entry: ${entry.id}`);
    }
    else {
      this.logger.error(`Redis Streams event remains pending. Event: ${entry.message.eventName}, Entry: ${entry.id}, Delivery: ${delivery.attempts}/${MAX_DELIVERY_ATTEMPTS}, Error type: ${errorType(error)}`);
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function compareStreamIds(left: string, right: string): number {
  const [leftMilliseconds, leftSequence] = parseStreamId(left);
  const [rightMilliseconds, rightSequence] = parseStreamId(right);
  if (leftMilliseconds !== rightMilliseconds) return leftMilliseconds < rightMilliseconds ? -1 : 1;
  if (leftSequence === rightSequence) return 0;
  return leftSequence < rightSequence ? -1 : 1;
}

function parseStreamId(id: string): [bigint, bigint] {
  const match = /^(\d+)-(\d+)$/.exec(id);
  if (!match) throw new TypeError(`Invalid Redis stream ID: ${id}`);
  return [BigInt(match[1]), BigInt(match[2])];
}
