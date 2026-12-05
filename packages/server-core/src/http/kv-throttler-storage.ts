import { createHash } from 'node:crypto';

import { KvStore } from '#kv-store/kv-store.service';

interface ThrottlerStorageRecord {
  totalHits: number
  timeToExpire: number
  isBlocked: boolean
  timeToBlockExpire: number
}

export class KvThrottlerStorage {
  constructor(
    private readonly kvStore: KvStore,
    private readonly namespace: string,
  ) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    const keyHash = createHash('sha256').update(`${throttlerName}:${key}`).digest('hex');
    const prefix = `${this.namespace}:http-throttle:${keyHash}`;
    const result = await this.kvStore.incrementWithBlock(
      `${prefix}:requests`,
      `${prefix}:blocked`,
      ttl,
      limit,
      blockDuration,
    );

    return {
      totalHits: result.value,
      timeToExpire: Math.ceil(result.remainingTtlMilliseconds / 1_000),
      isBlocked: result.blocked,
      timeToBlockExpire: Math.ceil(result.blockedTtlMilliseconds / 1_000),
    };
  }
}
