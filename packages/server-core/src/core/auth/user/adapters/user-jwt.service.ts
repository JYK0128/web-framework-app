import { createHash, createHmac } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApplicationError, TimeUtil, uuid } from '@pkg/shared/common';
import { compactVerify, SignJWT } from 'jose';

import { type UserJwtClaims, verifiedUserJwtClaimsSchema } from '#core/auth/user/adapters/user-jwt.claims';
import { type RefreshLockCompletion, type RefreshToken, TokenStore } from '#core/auth/user/token/stores/token.store';
import { AUTH_READER, type AuthReader, type AuthUser, type CreateTokenPairOptions, type IUserAuthService, type LogoutInput, type RefreshInput, type TokenPairResult, USER_AUTH_POLICY_OPTIONS, USER_JWT_OPTIONS, type UserAuthPolicyOptions, type UserJwtOptions } from '#core/auth/user/user-auth.interface';
import type { AuthPrincipal } from '#http/types/principal.type';

interface TokenIssueOptions {
  rememberMe: boolean
  familyId?: string
  expectedCurrentTokenHash?: string
  refreshLockCompletion?: RefreshLockCompletion
  refreshToken?: string
  parentTokenHash?: string | null
}

const REFRESH_LOCK_TTL_SECONDS = 60;
const REFRESH_ROTATION_WAIT_MS = 25_000;
const REFRESH_REPLAY_WINDOW_MS = 30_000;
const REFRESH_REPLAY_WINDOW_SECONDS = REFRESH_REPLAY_WINDOW_MS / 1_000;
const REFRESH_REPLAY_CHAIN_LIMIT = 32;
const UNKNOWN_TOKEN_FAMILY_EXPIRY = new Date('9999-12-31T23:59:59.999Z');

@Injectable()
export class UserJwtService implements IUserAuthService {
  private readonly logger = new Logger(UserJwtService.name);

  constructor(
    @Inject(AUTH_READER) private readonly reader: AuthReader,
    private readonly tokenStore: TokenStore,
    @Inject(USER_AUTH_POLICY_OPTIONS) private readonly policy: UserAuthPolicyOptions,
    @Inject(USER_JWT_OPTIONS) private readonly jwt: UserJwtOptions,
  ) {}

  async login(user: AuthUser, options?: CreateTokenPairOptions): Promise<TokenPairResult> {
    let issuance = await this.getIssuanceContext(user.id);
    if (!hasSameAuthenticationVersion(issuance, user)) throw authenticationRequired();
    if (this.jwt.revokeOnLogin) {
      if (!await this.reader.incrementUserAuthVersionIfCurrent(user.id, user.authVersion)) throw authenticationRequired();
      await this.purgeUserTokenStoreBestEffort(user.id);
      issuance = await this.getIssuanceContext(user.id);
      if (!hasSameAuthenticationVersion(issuance, user, user.authVersion + 1)) throw authenticationRequired();
    }
    return this.issue(issuance, { rememberMe: options?.rememberMe === true });
  }

  async refresh(input: RefreshInput): Promise<TokenPairResult> {
    if (!input.refreshToken) throw authenticationRequired();
    const lockId = uuid();
    const clientId = input.clientId ?? null;
    const lock = await this.tokenStore.acquireRefreshLock(input.refreshToken, lockId, REFRESH_LOCK_TTL_SECONDS, clientId);
    if (lock.state === 'completed') return this.refreshAfterCompletedRotation(input.refreshToken, clientId, lock.clientId);
    if (lock.state === 'processing') return this.waitForRefreshRotation(input.refreshToken, clientId, lock.clientId);
    let rotationSucceeded = false;
    try {
      const result = await this.rotateRefreshToken(input.refreshToken, lockId, clientId);
      rotationSucceeded = true;
      return result;
    }
    finally {
      if (!rotationSucceeded) {
        try {
          await this.tokenStore.releaseRefreshLock(input.refreshToken, lockId);
        }
        catch (error) {
          this.logger.warn(`Refresh token rotation lock cleanup failed. Error type: ${getErrorType(error)}`);
        }
      }
    }
  }

  private async refreshAfterCompletedRotation(refreshToken: string, clientId: string | null, completedClientId: string | null): Promise<TokenPairResult> {
    if (clientId && completedClientId === clientId) {
      const familyId = await this.tokenStore.findTokenFamilyId(refreshToken);
      const replay = familyId ? await this.getRecentRotation(refreshToken, familyId, clientId) : null;
      if (replay) return replay;
    }
    return this.rotateRefreshToken(refreshToken);
  }

  private async waitForRefreshRotation(refreshToken: string, clientId: string | null, processingClientId: string | null): Promise<TokenPairResult> {
    if (!clientId || processingClientId !== clientId) {
      throw new ApplicationError({ code: 'CONFLICT', status: HttpStatus.CONFLICT });
    }
    const replay = await this.waitForConcurrentRotation(refreshToken, clientId);
    if (replay) return replay;
    throw new ApplicationError({ code: 'CONFLICT', status: HttpStatus.CONFLICT });
  }

  private async rotateRefreshToken(refreshToken: string, lockId?: string, clientId: string | null = null): Promise<TokenPairResult> {
    const read = await this.tokenStore.readToken(refreshToken);
    if ('reason' in read) {
      if (read.familyId) await this.revokeTokenFamily(read.familyId);
      throw authenticationRequired();
    }
    const token = read.record;
    const issuance = await this.requireRefreshIssuance(token);
    return this.issue(issuance, {
      rememberMe: token.rememberMe,
      familyId: token.familyId,
      expectedCurrentTokenHash: read.tokenHash,
      ...(lockId ? { refreshLockCompletion: { lockId, replayWindowSeconds: REFRESH_REPLAY_WINDOW_SECONDS, clientId } } : {}),
      refreshToken: this.deriveRefreshToken(refreshToken),
      parentTokenHash: read.tokenHash,
    });
  }

  private async requireRefreshIssuance(token: RefreshToken): Promise<AuthUser> {
    if (await this.reader.isTokenFamilyRevoked(token.familyId)) throw authenticationRequired();
    const issuance = await this.getIssuanceContext(token.sub);
    if (!issuance || token.authVersion !== issuance.authVersion
      || token.roleId !== issuance.role?.id
      || token.roleAuthVersion !== issuance.role?.authVersion) {
      await this.revokeTokenFamily(token.familyId);
      throw authenticationRequired();
    }
    return issuance;
  }

  private async waitForConcurrentRotation(refreshToken: string, clientId: string): Promise<TokenPairResult | null> {
    const deadline = Date.now() + REFRESH_ROTATION_WAIT_MS;
    let pollDelay = 25;
    while (Date.now() < deadline) {
      const read = await this.tokenStore.readToken(refreshToken);
      if ('reason' in read && read.reason === 'reused' && read.familyId) {
        const replay = await this.getRecentRotation(refreshToken, read.familyId, clientId);
        if (replay) return replay;
        if (!await this.tokenStore.isFamilyActive(read.familyId)) return null;
      }
      await new Promise((resolve) => setTimeout(resolve, pollDelay));
      pollDelay = Math.min(pollDelay * 2, 400);
    }
    return null;
  }

  private async getRecentRotation(refreshToken: string, familyId: string, clientId: string): Promise<TokenPairResult | null> {
    let candidate = refreshToken;
    for (let attempt = 0; attempt < REFRESH_REPLAY_CHAIN_LIMIT; attempt += 1) {
      const replay = await this.findCurrentReplayToken(candidate, familyId, clientId);
      if (!replay || await this.reader.isTokenFamilyRevoked(familyId)) return null;
      const user = await this.getIssuanceContext(replay.record.sub);
      if (!user || !familyMatchesUser(replay.record, user)) return null;

      const accessToken = await this.issueAccessToken(user, replay.record.rememberMe, 'access', undefined, familyId);
      if (await this.isReplayTokenCurrent(replay, user, familyId)) return { accessToken, refreshToken: replay.token };
      candidate = replay.token;
    }
    return null;
  }

  private async findCurrentReplayToken(refreshToken: string, familyId: string, clientId: string): Promise<{ token: string, record: RefreshToken, tokenHash: string } | null> {
    let parentTokenHash = createHash('sha256').update(refreshToken).digest('hex');
    let candidate = this.deriveRefreshToken(refreshToken);

    // A delayed duplicate may arrive after a later request already rotated its
    // successor. Follow only this same client's recent chain to avoid treating
    // that legitimate race as token theft and revoking the whole family.
    for (let depth = 0; depth < REFRESH_REPLAY_CHAIN_LIMIT; depth += 1) {
      const next = await this.tokenStore.readToken(candidate);
      if ('reason' in next) {
        if (next.reason !== 'reused' || next.familyId !== familyId) return null;
        parentTokenHash = createHash('sha256').update(candidate).digest('hex');
        candidate = this.deriveRefreshToken(candidate);
        continue;
      }

      if (next.record.familyId !== familyId
        || next.record.parentTokenHash !== parentTokenHash
        || next.record.rotationClientId !== clientId
        || next.record.rotatedAt === null
        || Date.now() - next.record.rotatedAt > REFRESH_REPLAY_WINDOW_MS) return null;
      return { token: candidate, record: next.record, tokenHash: next.tokenHash };
    }

    return null;
  }

  private async isReplayTokenCurrent(replay: { token: string, record: RefreshToken, tokenHash: string }, user: AuthUser, familyId: string): Promise<boolean> {
    const [currentToken, currentUser, familyStillActive, familyStillRevoked] = await Promise.all([
      this.tokenStore.readToken(replay.token),
      this.reader.findUserById(user.id),
      this.tokenStore.isFamilyActive(familyId),
      this.reader.isTokenFamilyRevoked(familyId),
    ]);
    return !('reason' in currentToken)
      && currentToken.tokenHash === replay.tokenHash
      && this.isUsableUser(currentUser)
      && hasSameAuthenticationVersion(currentUser, user)
      && familyStillActive
      && !familyStillRevoked;
  }

  private deriveRefreshToken(previousRefreshToken: string): string {
    const successor = createHmac('sha256', this.jwt.secret)
      .update('user-refresh-rotation:v1:')
      .update(previousRefreshToken)
      .digest('base64url');
    return `rt_${successor}`;
  }

  async issueSocketToken(userId: string, familyId: string): Promise<string> {
    const [user, familyRevoked, family] = await Promise.all([
      this.reader.findUserById(userId),
      this.reader.isTokenFamilyRevoked(familyId),
      this.tokenStore.getActiveFamily(familyId),
    ]);
    if (!this.isUsableUser(user) || !family || family.sub !== userId || familyRevoked || !familyMatchesUser(family, user)) throw authenticationRequired();
    const socketToken = await this.issueAccessToken(user, false, 'socket', 60, familyId);
    const [currentUser, familyStillActive, familyStillRevoked] = await Promise.all([
      this.reader.findUserById(userId),
      this.tokenStore.isFamilyActive(familyId),
      this.reader.isTokenFamilyRevoked(familyId),
    ]);
    if (!this.isUsableUser(currentUser) || !hasSameAuthenticationVersion(currentUser, user)
      || !familyStillActive || familyStillRevoked) throw authenticationRequired();
    return socketToken;
  }

  async isTokenFamilyValid(familyId: string): Promise<boolean> {
    const [revoked, active] = await Promise.all([
      this.reader.isTokenFamilyRevoked(familyId),
      this.tokenStore.isFamilyActive(familyId),
    ]);
    return !revoked && active;
  }

  async getAuthenticatedUser(principal: Extract<AuthPrincipal, { type: 'user' }>): Promise<AuthUser | null> {
    if (principal.tokenExpiresAt <= Date.now()
      || (principal.passwordExpiresAt !== null && principal.passwordExpiresAt <= Date.now())
      || !await this.isTokenFamilyValid(principal.tokenFamilyId)) return null;

    const user = await this.reader.findUserById(principal.id);
    if (!this.isUsableUser(user)
      || !user.role
      || (this.policy.requirePhoneNumberVerification && !user.phoneNumberVerified)
      || (this.policy.twoFactorRequired && !user.twoFactorEnabled)
      || user.authVersion !== principal.authVersion
      || user.role.id !== principal.roleId
      || user.role.authVersion !== principal.roleAuthVersion) return null;
    return user;
  }

  async listUserTokens(userId: string): Promise<RefreshToken[]> {
    const user = await this.reader.findUserById(userId);
    if (!this.isUsableUser(user)) return [];
    const records = await this.tokenStore.listUserTokens(userId);
    const currentRecords = records.filter((record) => record.authVersion === user.authVersion
      && record.roleId === user.role?.id
      && record.roleAuthVersion === user.role?.authVersion);
    const revoked = await this.reader.getRevokedTokenFamilies(currentRecords.map((record) => record.familyId));
    return currentRecords.filter((record) => !revoked.has(record.familyId));
  }

  private async issue(user: AuthUser, options: TokenIssueOptions): Promise<TokenPairResult> {
    const role = user.role;
    if (!role) throw new ApplicationError({ code: 'FORBIDDEN', status: HttpStatus.FORBIDDEN });
    const rememberMe = options.rememberMe;
    const familyId = options.familyId ?? uuid();
    const issuedAccessToken = await this.issueAccessToken(user, rememberMe, 'access', undefined, familyId);
    const refreshToken = options.refreshToken ?? `rt_${uuid()}`;
    const { familyTtlSeconds, retentionTtlSeconds } = this.getTokenTtls(rememberMe);
    const rotatedAt = options.parentTokenHash ? Date.now() : null;
    await this.tokenStore.storeToken(refreshToken, {
      sub: user.id,
      rememberMe,
      familyId,
      roleId: role.id,
      authVersion: user.authVersion,
      roleAuthVersion: role.authVersion,
      expiresAt: Date.now() + TimeUtil.ms.second(retentionTtlSeconds),
      parentTokenHash: options.parentTokenHash ?? null,
      rotatedAt,
      rotationClientId: options.refreshLockCompletion?.clientId ?? null,
    }, retentionTtlSeconds, familyTtlSeconds, options.expectedCurrentTokenHash, options.refreshLockCompletion);
    try {
      const currentUser = await this.reader.findUserById(user.id);
      if (!this.isUsableUser(currentUser)
        || !currentUser.role
        || currentUser.authVersion !== user.authVersion
        || currentUser.role.id !== role.id
        || currentUser.role.authVersion !== role.authVersion) {
        throw authenticationRequired();
      }
      if (await this.reader.isTokenFamilyRevoked(familyId)) throw authenticationRequired();
    }
    catch (error) {
      try {
        await this.reader.revokeTokenFamily(familyId, new Date(Date.now() + TimeUtil.ms.second(retentionTtlSeconds)));
      }
      catch (cleanupError) {
        this.logger.error(`Failed to persist cleanup for an invalidated token family. Error type: ${cleanupError instanceof Error ? cleanupError.name : 'UnknownError'}`);
      }
      try {
        await this.tokenStore.revokeTokenFamily(familyId);
      }
      catch (cleanupError) {
        this.logger.error(`Failed to clean up an invalidated token family. Error type: ${cleanupError instanceof Error ? cleanupError.name : 'UnknownError'}`);
      }
      throw error;
    }
    return { accessToken: issuedAccessToken, refreshToken };
  }

  private async getIssuanceContext(userId: string): Promise<AuthUser | null> {
    const user = await this.reader.findUserById(userId);
    return this.isUsableUser(user) ? user : null;
  }

  private isUsableUser(user: AuthUser | null): user is AuthUser {
    return isUsableUser(user) && (!this.policy.requireEmailVerification || user.emailVerified);
  }

  private async issueAccessToken(user: AuthUser, rememberMe: boolean, tokenUse: 'access' | 'socket', ttlSeconds: number | undefined, familyId: string): Promise<string> {
    if (!user.role) throw new ApplicationError({ code: 'FORBIDDEN', status: HttpStatus.FORBIDDEN });
    const payload: Omit<UserJwtClaims, 'sub'> = {
      rememberMe,
      tokenUse,
      authVersion: user.authVersion,
      roleAuthVersion: user.role.authVersion,
      roleId: user.role.id,
      familyId,
    };
    return new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(this.jwt.issuer).setAudience(this.jwt.audience).setSubject(user.id).setIssuedAt()
      .setExpirationTime(`${ttlSeconds ?? TimeUtil.s.minute(this.jwt.accessTokenTtlMinutes)}s`)
      .sign(new TextEncoder().encode(this.jwt.secret));
  }

  private getTokenTtls(rememberMe: boolean): { familyTtlSeconds: number, retentionTtlSeconds: number } {
    const familyTtlSeconds = rememberMe ? TimeUtil.s.day(this.jwt.rememberMeDays) : TimeUtil.s.minute(this.jwt.refreshIdleTimeoutMinutes);
    return { familyTtlSeconds, retentionTtlSeconds: familyTtlSeconds + TimeUtil.s.minute(this.jwt.accessTokenTtlMinutes) + 60 };
  }

  async logout(input: LogoutInput): Promise<void> {
    const familyId = input.accessToken ? await this.getLogoutFamilyId(input.accessToken) : null;
    if (familyId) {
      await this.revokeTokenFamily(familyId);
      return;
    }
    if (input.refreshToken) {
      const tokenFamilyId = await this.tokenStore.findTokenFamilyId(input.refreshToken);
      if (tokenFamilyId) await this.revokeTokenFamily(tokenFamilyId);
    }
  }

  private async getLogoutFamilyId(accessToken: string): Promise<string | null> {
    try {
      const verified = await compactVerify(accessToken, new TextEncoder().encode(this.jwt.secret), { algorithms: ['HS256'] });
      if (verified.protectedHeader.typ !== 'JWT') return null;
      const payload: unknown = JSON.parse(new TextDecoder().decode(verified.payload));
      if (!payload || typeof payload !== 'object') return null;
      const rawClaims = payload as Record<string, unknown>;
      if (rawClaims.iss !== this.jwt.issuer) return null;
      const audiences = Array.isArray(rawClaims.aud) ? rawClaims.aud : [rawClaims.aud];
      if (!audiences.includes(this.jwt.audience)) return null;
      const claims = verifiedUserJwtClaimsSchema.safeParse(rawClaims);
      if (!claims.success || claims.data.tokenUse !== 'access') return null;
      return claims.data.familyId;
    }
    catch {
      return null;
    }
  }

  async revokeTokenFamily(familyId: string): Promise<void> {
    const maxRetention = Math.max(this.getTokenTtls(false).retentionTtlSeconds, this.getTokenTtls(true).retentionTtlSeconds);
    const configuredExpiry = Date.now() + TimeUtil.ms.second(maxRetention);
    let storedExpiry: number | null = null;
    let storedExpiryUnknown = false;
    try {
      storedExpiry = await this.tokenStore.getFamilyRetentionExpiresAt(familyId);
    }
    catch (error) {
      storedExpiryUnknown = true;
      this.logger.warn(`Could not read stored token family expiry. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    // A previous deployment may have issued a longer-lived family than the current config.
    // If Redis is unavailable, retain the durable revocation indefinitely instead of guessing.
    const revocationExpiry = storedExpiryUnknown
      ? UNKNOWN_TOKEN_FAMILY_EXPIRY
      : new Date(Math.max(configuredExpiry, storedExpiry ?? 0));
    try {
      await this.reader.revokeTokenFamily(familyId, revocationExpiry);
    }
    catch (error) {
      // If the durable revocation write fails, still remove the active Redis family.
      // The database error remains visible to the caller so it can report incomplete revocation.
      try {
        await this.tokenStore.revokeTokenFamily(familyId);
      }
      catch (cleanupError) {
        this.logger.error(`Token family revocation failed in both database and Redis. Error types: ${getErrorType(error)}, ${getErrorType(cleanupError)}`);
      }
      throw error;
    }
    try {
      await this.tokenStore.revokeTokenFamily(familyId);
    }
    catch (error) {
      // The database revocation is checked on every access and refresh; Redis removal is cleanup.
      this.logger.warn(`Token family revoked but Redis cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }

  async revokeUserTokens(userId: string): Promise<void> {
    await this.reader.incrementUserAuthVersion(userId);
    await this.purgeUserTokenStoreBestEffort(userId);
  }

  async purgeUserTokenStore(userId: string): Promise<void> {
    const user = await this.reader.findUserById(userId);
    await this.tokenStore.revokeUserTokens(userId, user?.authVersion);
  }

  async purgeRoleTokenStore(roleId: string): Promise<void> {
    const roleAuthVersion = await this.reader.getRoleAuthVersion(roleId);
    await this.tokenStore.revokeRoleTokens(roleId, roleAuthVersion);
  }

  private async purgeUserTokenStoreBestEffort(userId: string): Promise<void> {
    try {
      await this.purgeUserTokenStore(userId);
    }
    catch (error) {
      this.logger.warn(`User auth version updated but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }
}

function isUsableUser(user: AuthUser | null): user is AuthUser {
  return Boolean(user && !user.isDeleted && !user.isBanned && !user.isLocked && user.role);
}

function hasSameAuthenticationVersion(issuance: AuthUser | null, expected: AuthUser, authVersion = expected.authVersion): issuance is AuthUser {
  return Boolean(issuance && issuance.authVersion === authVersion
    && issuance.role && expected.role
    && issuance.role.id === expected.role.id
    && issuance.role.authVersion === expected.role.authVersion);
}

function familyMatchesUser(family: RefreshToken, user: AuthUser): boolean {
  return Boolean(user.role && family.authVersion === user.authVersion
    && family.roleId === user.role.id && family.roleAuthVersion === user.role.authVersion);
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function authenticationRequired(): ApplicationError {
  return new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
}
