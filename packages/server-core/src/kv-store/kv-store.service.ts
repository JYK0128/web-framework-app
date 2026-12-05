import { Inject, Injectable } from '@nestjs/common';

import { type IncrementWithBlockResult, KV_ADAPTER, type KvAdapter, type KvConditionalSet } from './kv-store.interface';

@Injectable()
export class KvStore implements KvAdapter {
  constructor(
    @Inject(KV_ADAPTER)
    private readonly adapter: KvAdapter,
  ) {}

  get name(): string {
    return this.adapter.name;
  }

  get<T = string>(key: string): Promise<T | null> {
    return this.adapter.get<T>(key);
  }

  getAndDelete<T = string>(key: string): Promise<T | null> {
    return this.adapter.getAndDelete<T>(key);
  }

  move<T = string>(sourceKey: string, destinationKey: string): Promise<T | null> {
    return this.adapter.move<T>(sourceKey, destinationKey);
  }

  set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    return this.adapter.set(key, value, ttlSeconds);
  }

  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return this.adapter.setIfAbsent(key, value, ttlSeconds);
  }

  setIfValue(key: string, expectedValue: string, value: string, ttlSeconds: number): Promise<boolean> {
    return this.adapter.setIfValue(key, expectedValue, value, ttlSeconds);
  }

  setIfValues(operations: KvConditionalSet[]): Promise<boolean> {
    return this.adapter.setIfValues(operations);
  }

  setOrThrow(key: string, value: string, ttlSeconds?: number): Promise<void> {
    return this.adapter.setOrThrow(key, value, ttlSeconds);
  }

  del(key: string): Promise<void> {
    return this.adapter.del(key);
  }

  delIfValue(key: string, value: string): Promise<boolean> {
    return this.adapter.delIfValue(key, value);
  }

  increment(key: string): Promise<number> {
    return this.adapter.increment(key);
  }

  expire(key: string, ttlSeconds: number): Promise<boolean> {
    return this.adapter.expire(key, ttlSeconds);
  }

  getTtlSeconds(key: string): Promise<number | null> {
    return this.adapter.getTtlSeconds(key);
  }

  incrementWithBlock(counterKey: string, blockKey: string, ttlMilliseconds: number, limit: number, blockDurationMilliseconds: number): Promise<IncrementWithBlockResult> {
    return this.adapter.incrementWithBlock(counterKey, blockKey, ttlMilliseconds, limit, blockDurationMilliseconds);
  }

  exists(key: string): Promise<boolean> {
    return this.adapter.exists(key);
  }

  hSet(key: string, fieldOrRecord: string | Record<string, string>, value?: string): Promise<number> {
    return this.adapter.hSet(key, fieldOrRecord, value);
  }

  hSetAndExtendTtl(key: string, field: string, value: string, ttlSeconds: number): Promise<number> {
    return this.adapter.hSetAndExtendTtl(key, field, value, ttlSeconds);
  }

  hGetAll(key: string): Promise<Record<string, string>> {
    return this.adapter.hGetAll(key);
  }

  hDel(key: string, field: string): Promise<void> {
    return this.adapter.hDel(key, field);
  }

  hDelIfKeyValue(key: string, field: string, conditionKey: string, expectedValue: string | null): Promise<boolean> {
    return this.adapter.hDelIfKeyValue(key, field, conditionKey, expectedValue);
  }

  ping(): Promise<boolean> {
    return this.adapter.ping();
  }
}
