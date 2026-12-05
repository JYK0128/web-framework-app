import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { KvStore } from '@pkg/server-core/kv-store';

const DELIVERY_LOCK_TTL_SECONDS = 300;

export async function deliverAuthEmailOnce(
  kvStore: KvStore,
  challengeKey: string,
  ttlSeconds: number,
  logger: Logger,
  send: () => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) throw new TypeError('Auth email notification TTL must be a positive integer');
  const sentKey = `${challengeKey}:email-sent`;
  if (await kvStore.get<string>(sentKey)) return;

  const lockKey = `${challengeKey}:email-delivery`;
  const lockToken = randomUUID();
  if (!await kvStore.setIfAbsent(lockKey, lockToken, Math.min(ttlSeconds, DELIVERY_LOCK_TTL_SECONDS))) {
    throw new Error('Auth email notification delivery is already in progress');
  }

  try {
    if (await kvStore.get<string>(sentKey)) return;
    if (!await kvStore.exists(challengeKey)) return;
    await send();
    try {
      await kvStore.setIfAbsent(sentKey, '1', ttlSeconds);
    }
    catch (error) {
      logger.warn(`Auth email was sent but delivery marker could not be saved. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }
  finally {
    try {
      await kvStore.delIfValue(lockKey, lockToken);
    }
    catch (error) {
      logger.warn(`Auth email delivery lock cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }
}
