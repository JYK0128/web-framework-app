import { Injectable } from '@nestjs/common';
import { ApplicationError, jsonSafeParse, valueIf } from '@pkg/shared/common';

import type { IncrementWithBlockResult, KvAdapter, KvConditionalSet } from '#kv-store/kv-store.interface';

interface MemoryStoreItem {
  value: string
  expiresAt?: number
}

@Injectable()
export class InMemoryAdapter implements KvAdapter {
  readonly name = 'in-memory';
  private readonly store = new Map<string, MemoryStoreItem>();
  private readonly hashStore = new Map<string, Map<string, string>>();
  private readonly hashExpiresAt = new Map<string, number>();

  async get<T = string>(key: string): Promise<T | null> {
    this.assertStringType(key);
    const item = this.getValidItem(key);
    if (!item) return null;
    return this.deserialize<T>(item.value);
  }

  async getAndDelete<T = string>(key: string): Promise<T | null> {
    this.assertStringType(key);
    const item = this.getValidItem(key);
    if (!item) return null;
    this.store.delete(key);
    return this.deserialize<T>(item.value);
  }

  async move<T = string>(sourceKey: string, destinationKey: string): Promise<T | null> {
    this.assertStringType(sourceKey);
    const item = this.getValidItem(sourceKey);
    if (!item) return null;
    if (sourceKey !== destinationKey) {
      this.store.delete(sourceKey);
      this.hashStore.delete(destinationKey);
      this.hashExpiresAt.delete(destinationKey);
      this.store.set(destinationKey, item);
    }
    return this.deserialize<T>(item.value);
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const serialized = this.serialize(value);
    const expiresAt = valueIf(Boolean(ttlSeconds && ttlSeconds > 0), Date.now() + (ttlSeconds ?? 0) * 1000);
    this.hashStore.delete(key);
    this.hashExpiresAt.delete(key);
    this.store.set(key, { value: serialized, expiresAt });
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const existing = this.getValidItem(key);
    if (existing || this.getValidHash(key)) {
      return false;
    }
    const expiresAt = Date.now() + Math.max(1, ttlSeconds) * 1000;
    this.store.set(key, { value: this.serialize(value), expiresAt });
    return true;
  }

  async setIfValue(key: string, expectedValue: string, value: string, ttlSeconds: number): Promise<boolean> {
    this.assertStringType(key);
    const item = this.getValidItem(key);
    if (!item || item.value !== this.serialize(expectedValue)) return false;
    this.store.set(key, { value: this.serialize(value), expiresAt: Date.now() + Math.max(1, ttlSeconds) * 1000 });
    return true;
  }

  async setIfValues(operations: KvConditionalSet[]): Promise<boolean> {
    if (operations.length === 0) return true;
    const matches = operations.every(({ key, expectedValue }) => {
      const item = this.getValidItem(key);
      const hash = this.getValidHash(key);
      if (expectedValue === null) return !item && !hash;
      if (hash) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
      return item?.value === this.serialize(expectedValue);
    });
    if (!matches) return false;
    const now = Date.now();
    for (const { key, value, ttlSeconds } of operations) {
      this.hashStore.delete(key);
      this.hashExpiresAt.delete(key);
      this.store.set(key, { value: this.serialize(value), expiresAt: now + Math.max(1, ttlSeconds) * 1000 });
    }
    return true;
  }

  async setOrThrow(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (this.getValidItem(key) || this.getValidHash(key)) {
      throw new ApplicationError({ code: 'CONFLICT', status: 409 });
    }
    const expiresAt = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined;
    this.store.set(key, { value: this.serialize(value), expiresAt });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
    this.hashStore.delete(key);
    this.hashExpiresAt.delete(key);
  }

  async delIfValue(key: string, value: string): Promise<boolean> {
    this.assertStringType(key);
    const item = this.getValidItem(key);
    if (!item || item.value !== this.serialize(value)) return false;
    this.store.delete(key);
    return true;
  }

  async increment(key: string): Promise<number> {
    if (this.getValidHash(key)) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
    const item = this.getValidItem(key);
    if (item && !/^-?\d+$/.test(item.value)) throw new Error('ERR value is not an integer or out of range');
    const current = item ? Number(item.value) : 0;
    if (!Number.isSafeInteger(current)) throw new Error('ERR value is not an integer or out of range');
    const next = current + 1;
    if (!Number.isSafeInteger(next)) throw new Error('ERR increment or decrement would overflow');
    // Redis INCR stores an unquoted numeric value, so reads deserialize to a number.
    this.store.set(key, { value: String(next), ...(item?.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}) });
    return next;
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    const item = this.getValidItem(key);
    if (item) {
      item.expiresAt = Date.now() + Math.max(1, ttlSeconds) * 1000;
      return true;
    }
    const hash = this.getValidHash(key);
    if (!hash) return false;
    this.hashExpiresAt.set(key, Date.now() + Math.max(1, ttlSeconds) * 1000);
    return true;
  }

  async getTtlSeconds(key: string): Promise<number | null> {
    const item = this.getValidItem(key);
    if (item) return item.expiresAt === undefined ? null : Math.max(0, Math.floor((item.expiresAt - Date.now()) / 1000));
    const hash = this.getValidHash(key);
    if (!hash) return null;
    const expiresAt = this.hashExpiresAt.get(key);
    return expiresAt === undefined ? null : Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  }

  async incrementWithBlock(counterKey: string, blockKey: string, ttlMilliseconds: number, limit: number, blockDurationMilliseconds: number): Promise<IncrementWithBlockResult> {
    const now = Date.now();
    const block = this.getValidItem(blockKey);
    if (block) {
      return {
        value: limit + 1,
        remainingTtlMilliseconds: Math.max(0, (block.expiresAt ?? now) - now),
        blocked: true,
        blockedTtlMilliseconds: Math.max(0, (block.expiresAt ?? now) - now),
      };
    }

    const counter = this.getValidItem(counterKey);
    const recentHits = counter?.value.split(',').map(Number).filter((timestamp) => now - timestamp < ttlMilliseconds) ?? [];
    recentHits.push(now);
    const value = recentHits.length;
    const expiresAt = recentHits[0] + Math.max(1, ttlMilliseconds);
    const blocked = value > limit;
    const blockExpiresAt = blocked ? now + Math.max(1, blockDurationMilliseconds) : now;
    if (blocked) {
      this.store.delete(counterKey);
      this.store.set(blockKey, { value: '1', expiresAt: blockExpiresAt });
    }
    else {
      this.store.set(counterKey, { value: recentHits.join(','), expiresAt: now + Math.max(1, ttlMilliseconds) });
    }

    return {
      value,
      remainingTtlMilliseconds: Math.max(0, expiresAt - now),
      blocked,
      blockedTtlMilliseconds: Math.max(0, blockExpiresAt - now),
    };
  }

  async exists(key: string): Promise<boolean> {
    return this.getValidItem(key) !== null || this.getValidHash(key) !== null;
  }

  async hSet(key: string, fieldOrRecord: string | Record<string, string>, value?: string): Promise<number> {
    if (this.getValidItem(key)) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
    let hash = this.getValidHash(key);
    if (!hash) {
      this.hashExpiresAt.delete(key);
      hash = new Map<string, string>();
      this.hashStore.set(key, hash);
    }

    let addedCount = 0;
    if (typeof fieldOrRecord === 'object') {
      for (const [field, val] of Object.entries(fieldOrRecord)) {
        if (!hash.has(field)) addedCount += 1;
        hash.set(field, val);
      }
    }
    else {
      if (!hash.has(fieldOrRecord)) addedCount += 1;
      hash.set(fieldOrRecord, value ?? '');
    }

    return addedCount;
  }

  async hSetAndExtendTtl(key: string, field: string, value: string, ttlSeconds: number): Promise<number> {
    if (this.getValidItem(key)) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
    let hash = this.getValidHash(key);
    const existed = hash !== null;
    if (!hash) {
      hash = new Map<string, string>();
      this.hashStore.set(key, hash);
    }

    const added = hash.has(field) ? 0 : 1;
    hash.set(field, value);
    const currentExpiry = this.hashExpiresAt.get(key);
    const requestedExpiry = Date.now() + Math.max(1, Math.floor(ttlSeconds)) * 1000;
    if (!existed || currentExpiry === undefined || currentExpiry < requestedExpiry) {
      this.hashExpiresAt.set(key, requestedExpiry);
    }
    return added;
  }

  async hGetAll(key: string): Promise<Record<string, string>> {
    this.assertHashType(key);
    const hash = this.getValidHash(key);
    if (!hash) return {};
    return Object.fromEntries(hash.entries());
  }

  async hDel(key: string, field: string): Promise<void> {
    this.assertHashType(key);
    const hash = this.getValidHash(key);
    if (!hash) return;
    hash.delete(field);
    if (hash.size === 0) {
      this.hashStore.delete(key);
      this.hashExpiresAt.delete(key);
    }
  }

  async hDelIfKeyValue(key: string, field: string, conditionKey: string, expectedValue: string | null): Promise<boolean> {
    this.assertHashType(key);
    this.assertStringType(conditionKey);
    const condition = this.getValidItem(conditionKey);
    const matches = expectedValue === null ? condition === null : condition?.value === this.serialize(expectedValue);
    if (!matches) return false;
    const hash = this.getValidHash(key);
    if (!hash?.has(field)) return false;
    hash.delete(field);
    if (hash.size === 0) {
      this.hashStore.delete(key);
      this.hashExpiresAt.delete(key);
    }
    return true;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  private getValidItem(key: string): MemoryStoreItem | null {
    const item = this.store.get(key);
    if (!item) return null;

    if (item.expiresAt && item.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }

    return item;
  }

  private getValidHash(key: string): Map<string, string> | null {
    const hash = this.hashStore.get(key);
    if (!hash) return null;
    const expiresAt = this.hashExpiresAt.get(key);
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      this.hashStore.delete(key);
      this.hashExpiresAt.delete(key);
      return null;
    }
    return hash;
  }

  private assertStringType(key: string): void {
    if (this.getValidHash(key)) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
  }

  private assertHashType(key: string): void {
    if (this.getValidItem(key)) throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
  }

  private serialize(value: unknown): string {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: 400 });
    }
    return serialized;
  }

  private deserialize<T>(value: string): T | null {
    return jsonSafeParse<T>(value);
  }
}
