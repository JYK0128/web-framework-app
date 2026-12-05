import { createHash } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError } from '@pkg/shared/common';

import { type RefreshLockCompletion, type RefreshLockResult, type RefreshToken, type TokenReadResult, TokenStore } from '#core/auth/user/token/stores/token.store';
import type { KvConditionalSet } from '#kv-store/kv-store.interface';

import { REDIS_AUTH_STORE_NAMESPACE } from './redis-auth-store.config';

export { REDIS_AUTH_STORE_NAMESPACE } from './redis-auth-store.config';

@Injectable()
export class RedisTokenStore extends TokenStore {
  private readonly logger = new Logger(RedisTokenStore.name);

  constructor(private readonly kvStore: KvStore, @Inject(REDIS_AUTH_STORE_NAMESPACE) private readonly namespace: string) { super(); }

  private key(name: string): string { return `${this.namespace}:auth_token:${name}`; }
  private roleFamilies(roleId: string): string { return this.key(`role_families:${roleId}`); }
  private hash(token: string): string { return createHash('sha256').update(token).digest('hex'); }

  override async acquireRefreshLock(token: string, lockId: string, ttlSeconds: number, clientId: string | null): Promise<RefreshLockResult> {
    const lockKey = this.key(`refresh_lock:${this.hash(token)}`);
    const processingValue = `processing:${lockId}:${clientId ?? ''}`;
    if (await this.kvStore.setIfAbsent(lockKey, processingValue, ttlSeconds)) return { state: 'acquired' };
    const currentLock = await this.kvStore.get<string>(lockKey);
    if (currentLock?.startsWith('completed:')) {
      return { state: 'completed', clientId: currentLock.slice('completed:'.length) || null };
    }
    const lockClientId = currentLock?.startsWith('processing:') ? currentLock.split(':')[2] || null : null;
    return { state: 'processing', clientId: lockClientId };
  }

  override async releaseRefreshLock(token: string, lockId: string): Promise<boolean> {
    const lockKey = this.key(`refresh_lock:${this.hash(token)}`);
    const currentLock = await this.kvStore.get<string>(lockKey);
    if (!currentLock?.startsWith(`processing:${lockId}:`)) return false;
    return this.kvStore.delIfValue(lockKey, currentLock);
  }

  override async storeToken(token: string, record: RefreshToken, retentionTtlSeconds: number, familyTtlSeconds: number, expectedCurrentTokenHash?: string, refreshLockCompletion?: RefreshLockCompletion): Promise<void> {
    const hash = this.hash(token);
    const refreshKey = this.key(`refresh:${hash}`);
    const familyKey = this.key(`family:${record.familyId}`);
    const operations: KvConditionalSet[] = [
      { key: refreshKey, expectedValue: null, value: record, ttlSeconds: retentionTtlSeconds },
      {
        key: familyKey,
        expectedValue: expectedCurrentTokenHash ?? null,
        value: hash,
        ttlSeconds: familyTtlSeconds,
      },
    ];
    if (expectedCurrentTokenHash && refreshLockCompletion && record.parentTokenHash) {
      operations.push({
        key: this.key(`refresh_lock:${record.parentTokenHash}`),
        expectedValue: `processing:${refreshLockCompletion.lockId}:${refreshLockCompletion.clientId ?? ''}`,
        value: `completed:${refreshLockCompletion.clientId ?? ''}`,
        ttlSeconds: refreshLockCompletion.replayWindowSeconds,
      });
    }
    const rotationCommitted = await this.kvStore.setIfValues(operations);
    if (!rotationCommitted) throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    await this.indexTokenFamily(record, familyTtlSeconds);
    await this.archiveRotatedToken(expectedCurrentTokenHash);
  }

  private async indexTokenFamily(record: RefreshToken, familyTtlSeconds: number): Promise<void> {
    try {
      await this.addFamily(this.key(`user_families:${record.sub}`), record.familyId, familyTtlSeconds);
      if (record.roleId) {
        const previousRoleId = await this.kvStore.get<string>(this.key(`family_role:${record.familyId}`));
        if (previousRoleId && previousRoleId !== record.roleId) await this.kvStore.hDel(this.roleFamilies(previousRoleId), record.familyId);
        await this.kvStore.set(this.key(`family_role:${record.familyId}`), record.roleId, familyTtlSeconds);
        await this.addFamily(this.roleFamilies(record.roleId), record.familyId, familyTtlSeconds);
      }
    }
    catch (error) {
      try {
        await this.revokeTokenFamily(record.familyId);
      }
      catch (cleanupError) {
        this.logger.error(`Failed to clean up a partially stored token family. Error type: ${cleanupError instanceof Error ? cleanupError.name : 'UnknownError'}`);
      }
      throw error;
    }
  }

  private async archiveRotatedToken(expectedCurrentTokenHash?: string): Promise<void> {
    if (!expectedCurrentTokenHash) return;
    try {
      await this.kvStore.move(
        this.key(`refresh:${expectedCurrentTokenHash}`),
        this.key(`refresh_used:${expectedCurrentTokenHash}`),
      );
    }
    catch (error) {
      this.logger.warn(`Rotated refresh token history cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }

  private async addFamily(indexKey: string, familyId: string, ttlSeconds: number): Promise<void> {
    await this.kvStore.hSetAndExtendTtl(indexKey, familyId, '1', ttlSeconds);
  }

  override async readToken(token: string): Promise<TokenReadResult> {
    const hash = this.hash(token);
    const record = await this.kvStore.get<RefreshToken>(this.key(`refresh:${hash}`));
    if (record) {
      const currentHash = await this.kvStore.get<string>(this.key(`family:${record.familyId}`));
      if (!currentHash) return { reason: 'not-found' };
      if (currentHash !== hash) {
        return { reason: 'reused', familyId: record.familyId };
      }
      if (record.expiresAt <= Date.now()) {
        return { reason: 'not-found', familyId: record.familyId };
      }
      return { record, tokenHash: hash };
    }
    return this.handleReusedToken(hash);
  }

  override async findTokenFamilyId(token: string): Promise<string | null> {
    const hash = this.hash(token);
    const record = await this.kvStore.get<RefreshToken>(this.key(`refresh:${hash}`));
    if (record) return record.familyId;
    const usedRecord = await this.kvStore.get<RefreshToken>(this.key(`refresh_used:${hash}`));
    return usedRecord?.familyId ?? null;
  }

  override async isFamilyActive(familyId: string): Promise<boolean> {
    return this.kvStore.exists(this.key(`family:${familyId}`));
  }

  override async getActiveFamily(familyId: string): Promise<RefreshToken | null> {
    const family = await this.readFamilySnapshot(familyId);
    if (!family?.record || family.record.expiresAt <= Date.now()) return null;
    return family.record;
  }

  override async getFamilyRetentionExpiresAt(familyId: string): Promise<number | null> {
    const hash = await this.kvStore.get<string>(this.key(`family:${familyId}`));
    if (!hash) return null;
    const record = await this.kvStore.get<RefreshToken>(this.key(`refresh:${hash}`))
      ?? await this.kvStore.get<RefreshToken>(this.key(`refresh_used:${hash}`));
    if (!record || record.familyId !== familyId) return null;
    return record.expiresAt;
  }

  private async handleReusedToken(hash: string): Promise<{ reason: 'reused' | 'not-found', familyId?: string }> {
    const usedRecord = await this.kvStore.get<RefreshToken>(this.key(`refresh_used:${hash}`));
    const familyId = usedRecord?.familyId;
    if (!familyId) return { reason: 'not-found' };
    return { reason: 'reused', familyId };
  }

  override async revokeTokenFamily(familyId: string): Promise<void> {
    while (true) {
      const family = await this.readFamilySnapshot(familyId);
      if (!family) {
        const roleId = await this.kvStore.get<string>(this.key(`family_role:${familyId}`));
        if (roleId) await this.kvStore.hDel(this.roleFamilies(roleId), familyId);
        await this.kvStore.del(this.key(`family_role:${familyId}`));
        return;
      }
      if (await this.revokeFamilyIfCurrent(familyId, family.hash, family.record)) return;
    }
  }

  override async listUserTokens(userId: string): Promise<RefreshToken[]> {
    const familyIds = Object.keys(await this.kvStore.hGetAll(this.key(`user_families:${userId}`)));
    const records = await Promise.all(familyIds.map(async (familyId) => {
      const familyKey = this.key(`family:${familyId}`);
      const hash = await this.kvStore.get<string>(familyKey);
      const record = hash ? await this.kvStore.get<RefreshToken>(this.key(`refresh:${hash}`)) : null;
      const ttl = await this.kvStore.getTtlSeconds(familyKey);
      if (!record || record.sub !== userId || record.expiresAt <= Date.now() || ttl === null) {
        await this.kvStore.hDelIfKeyValue(this.key(`user_families:${userId}`), familyId, familyKey, hash);
        return null;
      }
      return { ...record, expiresAt: Math.min(record.expiresAt, Date.now() + ttl * 1000) };
    }));
    return records.filter((record): record is RefreshToken => Boolean(record));
  }

  override async revokeUserTokens(userId: string, keepAuthVersion: number | null = null): Promise<void> {
    const userFamiliesKey = this.key(`user_families:${userId}`);
    const familyIds = Object.keys(await this.kvStore.hGetAll(userFamiliesKey));
    await Promise.all(familyIds.map(async (familyId) => {
      const family = await this.readFamilySnapshot(familyId);
      // Preserve token families created after invalidation began; the durable authVersion check already rejects older tokens.
      if (keepAuthVersion !== null && family?.record?.sub === userId
        && family.record.expiresAt > Date.now() && family.record.authVersion >= keepAuthVersion) return;
      if (!family) {
        await this.kvStore.hDel(userFamiliesKey, familyId);
        return;
      }
      if (await this.revokeFamilyIfCurrent(familyId, family.hash, family.record)) {
        await this.kvStore.hDel(userFamiliesKey, familyId);
      }
    }));
  }

  override async revokeRoleTokens(roleId: string, keepRoleAuthVersion: number | null = null): Promise<void> {
    const roleFamiliesKey = this.roleFamilies(roleId);
    const familyIds = Object.keys(await this.kvStore.hGetAll(roleFamiliesKey));
    await Promise.all(familyIds.map(async (familyId) => {
      const family = await this.readFamilySnapshot(familyId);
      // A concurrent login may carry a newer role version than this cleanup snapshot.
      if (keepRoleAuthVersion !== null && family?.record?.roleId === roleId
        && family.record.expiresAt > Date.now() && family.record.roleAuthVersion >= keepRoleAuthVersion) return;
      if (!family) {
        await this.kvStore.hDel(roleFamiliesKey, familyId);
        return;
      }
      if (await this.revokeFamilyIfCurrent(familyId, family.hash, family.record)) {
        await this.kvStore.hDel(roleFamiliesKey, familyId);
      }
    }));
  }

  private async readFamilySnapshot(familyId: string): Promise<{ hash: string, record: RefreshToken | null } | null> {
    const hash = await this.kvStore.get<string>(this.key(`family:${familyId}`));
    if (!hash) return null;
    const stored = await this.kvStore.get<RefreshToken>(this.key(`refresh:${hash}`))
      ?? await this.kvStore.get<RefreshToken>(this.key(`refresh_used:${hash}`));
    if (!stored || stored.familyId !== familyId) return { hash, record: null };
    return { hash, record: stored };
  }

  private async revokeFamilyIfCurrent(familyId: string, expectedHash: string, record: RefreshToken | null): Promise<boolean> {
    const familyKey = this.key(`family:${familyId}`);
    if (!await this.kvStore.delIfValue(familyKey, expectedHash)) return false;

    await this.kvStore.del(this.key(`refresh:${expectedHash}`));
    if (record) await this.kvStore.hDel(this.key(`user_families:${record.sub}`), familyId);
    const indexedRoleId = await this.kvStore.get<string>(this.key(`family_role:${familyId}`));
    if (record?.roleId) await this.kvStore.hDel(this.roleFamilies(record.roleId), familyId);
    if (indexedRoleId && indexedRoleId !== record?.roleId) await this.kvStore.hDel(this.roleFamilies(indexedRoleId), familyId);
    await this.kvStore.del(this.key(`family_role:${familyId}`));
    return true;
  }
}
