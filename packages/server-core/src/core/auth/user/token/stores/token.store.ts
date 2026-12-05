export interface RefreshToken {
  sub: string
  rememberMe: boolean
  familyId: string
  expiresAt: number
  roleId: string
  authVersion: number
  roleAuthVersion: number
  parentTokenHash: string | null
  rotatedAt: number | null
  rotationClientId: string | null
}
export type TokenReadResult = { record: RefreshToken, tokenHash: string } | { reason: 'reused' | 'not-found', familyId?: string };
export type RefreshLockResult = { state: 'acquired' } | { state: 'processing' | 'completed', clientId: string | null };
export interface RefreshLockCompletion {
  lockId: string
  replayWindowSeconds: number
  clientId: string | null
}

export abstract class TokenStore {
  abstract storeToken(token: string, record: RefreshToken, retentionTtlSeconds: number, familyTtlSeconds: number, expectedCurrentTokenHash?: string, refreshLockCompletion?: RefreshLockCompletion): Promise<void>;
  abstract readToken(token: string): Promise<TokenReadResult>;
  abstract acquireRefreshLock(token: string, lockId: string, ttlSeconds: number, clientId: string | null): Promise<RefreshLockResult>;
  abstract releaseRefreshLock(token: string, lockId: string): Promise<boolean>;
  abstract findTokenFamilyId(token: string): Promise<string | null>;
  abstract isFamilyActive(familyId: string): Promise<boolean>;
  abstract getActiveFamily(familyId: string): Promise<RefreshToken | null>;
  abstract getFamilyRetentionExpiresAt(familyId: string): Promise<number | null>;
  abstract revokeTokenFamily(familyId: string): Promise<void>;
  abstract listUserTokens(userId: string): Promise<RefreshToken[]>;
  abstract revokeUserTokens(userId: string, keepAuthVersion?: number | null): Promise<void>;
  abstract revokeRoleTokens(roleId: string, keepRoleAuthVersion?: number | null): Promise<void>;
}
