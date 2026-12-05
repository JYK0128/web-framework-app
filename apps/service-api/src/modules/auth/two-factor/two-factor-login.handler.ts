import { randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { getCredentialPasswordVersion, type IUserAuthService, matchTotpStep, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';
import { decrypt } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, User } from '~/core/database/entities/auth';
import { TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { TwoFactorLoginCommand } from '~/modules/auth/two-factor/two-factor-login.command';
import { TwoFactorLoginResponseDto } from '~/modules/auth/two-factor/two-factor-login.response.dto';

interface TwoFactorLoginChallenge {
  userId: string
  method: 'credential' | 'oauth'
  rememberMe: boolean
  attempts: number
  credentialVersion?: string
  authVersion: number
  roleId: string
  roleAuthVersion: number
}

const PROCESSING_LOCK_TTL_SECONDS = 60;

@Injectable()
@CommandHandler(TwoFactorLoginCommand)
export class TwoFactorLoginHandler implements ICommandHandler<TwoFactorLoginCommand, TwoFactorLoginResponseDto> {
  private readonly logger = new Logger(TwoFactorLoginHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly kvStore: KvStore,
    @Inject(USER_AUTH_SERVICE)
    private readonly authTokenService: IUserAuthService,
  ) {}

  async execute(command: TwoFactorLoginCommand): Promise<TwoFactorLoginResponseDto> {
    const key = AuthKvStoreKey.twoFactorLoginChallenge(command.input.twoFactorChallengeToken);
    if (!await this.kvStore.get<string>(key)) throw invalidChallenge();
    const ttlSeconds = await this.kvStore.getTtlSeconds(key);
    if (ttlSeconds === null || ttlSeconds <= 0) throw invalidChallenge();
    const lockKey = `${key}:processing`;
    const lockId = randomUUID();
    if (!await this.kvStore.setIfAbsent(lockKey, lockId, Math.min(ttlSeconds, PROCESSING_LOCK_TTL_SECONDS))) throw invalidChallenge();
    try {
      return await this.completeLogin(command, key);
    }
    finally {
      try {
        await this.kvStore.delIfValue(lockKey, lockId);
      }
      catch (error) {
        this.logger.warn(`2단계 인증 처리 잠금 정리에 실패했습니다. 오류 유형: ${getErrorType(error)}`);
      }
    }
  }

  private async completeLogin(command: TwoFactorLoginCommand, key: string): Promise<TwoFactorLoginResponseDto> {
    const { code } = command.input;
    const rawRecord = await this.kvStore.get<string>(key);
    const challenge = parseChallenge(rawRecord);
    const challengeOwnerId = challenge?.userId;
    if (!rawRecord || !challenge || (challenge.method === 'credential' && !SECURITY_CONFIG.credentialAvailable)) {
      if (rawRecord) await this.kvStore.delIfValue(key, rawRecord);
      throw invalidChallenge();
    }

    const result = await this.em.transactional(async (em) => {
      const user = await em.findOne(User, { id: challenge.userId }, { populate: ['role'], refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!user || user.isDeleted || user.isBanned || user.isLocked || !user.role || user.role.deletedAt
        || user.authVersion !== challenge.authVersion
        || user.role.id !== challenge.roleId
        || user.role.authVersion !== challenge.roleAuthVersion
        || !user.twoFactorEnabled
        || !(SECURITY_CONFIG.twoFactor.required || SECURITY_CONFIG.twoFactor.enabled)) {
        throw invalidChallenge();
      }
      if (SECURITY_CONFIG.registration.requireEmailVerification && !user.emailVerified) {
        throw new ApplicationError({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          status: HttpStatus.FORBIDDEN,
        });
      }

      if (challenge.method === 'credential') {
        const account = await em.findOne(Account, { user: user.id, providerId: Account.PROVIDER_CREDENTIAL }, {
          filters: false,
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!account?.password || getCredentialPasswordVersion(account.password) !== challenge.credentialVersion) {
          throw invalidChallenge();
        }
      }

      const twoFactor = await em.findOne(TwoFactor, { user: user.id, verified: true }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!twoFactor) {
        throw invalidChallenge();
      }

      const now = new Date();
      if (twoFactor.isLockedAt(now)) {
        return new ApplicationError({ code: 'TWO_FACTOR_LOCKED', status: HttpStatus.TOO_MANY_REQUESTS });
      }
      const matchedStep = matchTotpStep(decrypt(twoFactor.secret, env.TWO_FACTOR_ENCRYPTION_KEY), code, SECURITY_CONFIG.twoFactor, now.getTime());
      if (matchedStep === null || (typeof twoFactor.lastUsedStep === 'number' && matchedStep <= twoFactor.lastUsedStep)) {
        twoFactor.recordVerificationFailure(now, SECURITY_CONFIG.lockout.maxFailureAttempts, TimeUtil.ms.minute(SECURITY_CONFIG.lockout.lockoutDurationMinutes));
        return new ApplicationError({ code: 'TWO_FACTOR_INVALID', status: HttpStatus.UNAUTHORIZED });
      }

      user.updateMetadata({
        lastLoginAt: now,
        failedLoginAttempts: 0,
        loginFailureWindowStartedAt: null,
        lockedUntil: null,
      });
      twoFactor.lastUsedStep = matchedStep;
      twoFactor.resetVerificationFailures();
      return { user, rememberMe: challenge.rememberMe } as const;
    }).catch(async (error: unknown) => {
      if (error instanceof ApplicationError && ['TWO_FACTOR_CHALLENGE_INVALID', 'EMAIL_VERIFICATION_REQUIRED'].includes(error.code)) {
        try {
          await this.kvStore.delIfValue(key, rawRecord);
        }
        catch (cleanupError) {
          this.logger.error(`2단계 인증 챌린지 정리에 실패했습니다. 오류 유형: ${getErrorType(cleanupError)}`);
        }
      }
      throw error;
    });
    if (result instanceof ApplicationError) {
      if (result.code === 'TWO_FACTOR_INVALID') await this.recordFailedAttempt(key, rawRecord, challenge);
      else if (result.code === 'TWO_FACTOR_LOCKED') await this.kvStore.delIfValue(key, rawRecord);
      throw result;
    }
    const tokenPair = await this.authTokenService.login(result.user, { rememberMe: result.rememberMe });
    let challengeConsumed: boolean;
    try {
      challengeConsumed = await this.kvStore.delIfValue(key, rawRecord);
    }
    catch (error) {
      await this.revokeIssuedSession(tokenPair.accessToken, tokenPair.refreshToken);
      throw error;
    }
    if (!challengeConsumed) {
      await this.revokeIssuedSession(tokenPair.accessToken, tokenPair.refreshToken);
      throw invalidChallenge();
    }
    if (challengeOwnerId) {
      try {
        await this.kvStore.hDel(AuthKvStoreKey.pendingTwoFactorLoginChallenges(challengeOwnerId), command.input.twoFactorChallengeToken);
      }
      catch (error) {
        this.logger.warn(`2단계 인증은 완료됐지만 챌린지 인덱스 정리에 실패했습니다. 오류 유형: ${getErrorType(error)}`);
      }
    }
    return TwoFactorLoginResponseDto.parse({
      accessToken: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken,
      requiresTwoFactor: false,
    });
  }

  private async recordFailedAttempt(key: string, rawRecord: string, challenge: TwoFactorLoginChallenge): Promise<void> {
    const ttlSeconds = await this.kvStore.getTtlSeconds(key);
    const nextAttempts = challenge.attempts + 1;
    if (!ttlSeconds || ttlSeconds <= 0 || nextAttempts >= SECURITY_CONFIG.lockout.maxFailureAttempts) {
      await this.kvStore.delIfValue(key, rawRecord);
      return;
    }

    if (!await this.kvStore.delIfValue(key, rawRecord)) throw invalidChallenge();
    await this.kvStore.set(key, JSON.stringify({ ...challenge, attempts: nextAttempts }), ttlSeconds);
  }

  private async revokeIssuedSession(accessToken: string, refreshToken: string): Promise<void> {
    try {
      await this.authTokenService.logout({ accessToken, refreshToken });
    }
    catch (error) {
      this.logger.error(`2단계 인증 처리 중 발급된 토큰 정리에 실패했습니다. 오류 유형: ${getErrorType(error)}`);
    }
  }
}

function parseChallenge(value: string | null): TwoFactorLoginChallenge | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Partial<TwoFactorLoginChallenge>;
    if (typeof candidate.userId !== 'string' || (candidate.method !== 'credential' && candidate.method !== 'oauth') || typeof candidate.rememberMe !== 'boolean'
      || typeof candidate.attempts !== 'number' || !Number.isInteger(candidate.attempts) || candidate.attempts < 0
      || (candidate.method === 'credential' && (typeof candidate.credentialVersion !== 'string' || !/^[a-f0-9]{64}$/u.test(candidate.credentialVersion)))
      || (candidate.method === 'oauth' && candidate.credentialVersion !== undefined)
      || typeof candidate.authVersion !== 'number' || !Number.isInteger(candidate.authVersion) || candidate.authVersion < 0
      || typeof candidate.roleId !== 'string' || !candidate.roleId
      || typeof candidate.roleAuthVersion !== 'number' || !Number.isInteger(candidate.roleAuthVersion) || candidate.roleAuthVersion < 0) return null;
    return {
      userId: candidate.userId,
      method: candidate.method,
      rememberMe: candidate.rememberMe,
      attempts: candidate.attempts,
      ...(candidate.credentialVersion ? { credentialVersion: candidate.credentialVersion } : {}),
      authVersion: candidate.authVersion,
      roleId: candidate.roleId,
      roleAuthVersion: candidate.roleAuthVersion,
    };
  }
  catch {
    return null;
  }
}

function invalidChallenge(): ApplicationError {
  return new ApplicationError({
    code: 'TWO_FACTOR_CHALLENGE_INVALID',
    status: HttpStatus.UNAUTHORIZED,
  });
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
