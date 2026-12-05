import { randomBytes, randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type AuthUser, getCredentialPasswordVersion, type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';
import { hashPassword, hashWithSecret, verifyPassword } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, User } from '~/core/database/entities/auth';
import { TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { LoginCommand } from '~/modules/auth/session/login.command';
import { LoginResponseDto } from '~/modules/auth/session/login.response.dto';

@Injectable()
@CommandHandler(LoginCommand)
export class LoginHandler implements ICommandHandler<LoginCommand, LoginResponseDto> {
  private readonly logger = new Logger(LoginHandler.name);
  private readonly dummyPasswordHash = hashPassword(randomBytes(32).toString('hex'));

  constructor(
    private readonly em: AppEntityManager,
    private readonly kvStore: KvStore,
    @Inject(USER_AUTH_SERVICE)
    private readonly authTokenService: IUserAuthService,
  ) {}

  // Login coordinates policy checks and persistence in sequence; keep the flow explicit.

  async execute(command: LoginCommand): Promise<LoginResponseDto> {
    const { input } = command;
    if (!SECURITY_CONFIG.credentialAvailable) throw new ApplicationError({ code: 'CREDENTIAL_AUTH_UNAVAILABLE', status: HttpStatus.FORBIDDEN });

    const normalizedEmail = input.email.trim().toLowerCase();
    const user = await this.em.findOne(User, { profile: { emailHash: hashWithSecret(normalizedEmail, env.PII_HASH_KEY) } }, { populate: ['role'] });
    if (!user) {
      await this.verifyCredentialPassword(input.password);
      throw invalidCredentials();
    }
    const userId = user.id;

    const account = await this.em.findOne(Account, {
      user: user.id,
      providerId: Account.PROVIDER_CREDENTIAL,
    });

    if (!account || !account.password) {
      await this.verifyCredentialPassword(input.password);
      throw invalidCredentials();
    }

    const isPasswordValid = await this.verifyCredentialPassword(input.password, account.password);
    if (!isPasswordValid) {
      const accountLocked = await this.em.transactional(async (em) => {
        const currentUser = await em.findOne(User, { id: userId }, { refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!currentUser || currentUser.isDeleted || currentUser.isBanned || currentUser.isLocked) return false;
        const currentAccount = await em.findOne(Account, {
          user: userId,
          providerId: Account.PROVIDER_CREDENTIAL,
        }, { refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!currentAccount?.password || currentAccount.password !== account.password) return false;

        const now = new Date();
        const attempts = getCurrentFailureAttempts(currentUser, now.getTime()) + 1;
        const patch: Record<string, unknown> = {
          failedLoginAttempts: attempts,
          loginFailureWindowStartedAt: getFailureWindowStartedAt(currentUser, now.getTime()),
          lockedUntil: attempts >= SECURITY_CONFIG.lockout.maxFailureAttempts
            ? new Date(now.getTime() + TimeUtil.ms.minute(SECURITY_CONFIG.lockout.lockoutDurationMinutes))
            : null,
        };
        currentUser.updateMetadata(patch);
        const locked = attempts >= SECURITY_CONFIG.lockout.maxFailureAttempts;
        if (locked) currentUser.authVersion += 1;
        await em.flush();
        return locked;
      });

      if (accountLocked) {
        try {
          await this.authTokenService.purgeUserTokenStore(userId);
        }
        catch (error) {
          this.logger.warn(`Account locked but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
        }
      }

      throw invalidCredentials();
    }

    const result = await this.em.transactional(async (em) => {
      const currentUser = await em.findOne(User, { id: userId }, { populate: ['role'], refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!currentUser || currentUser.isDeleted) throw new ApplicationError({ code: 'ACCOUNT_DELETED', status: HttpStatus.FORBIDDEN });
      if (currentUser.isBanned) throw new ApplicationError({ code: 'ACCOUNT_BANNED', status: HttpStatus.FORBIDDEN });
      if (currentUser.isLocked) throw new ApplicationError({ code: 'ACCOUNT_LOCKED', status: HttpStatus.FORBIDDEN });
      if (!currentUser.role || currentUser.role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_ASSIGNED', status: HttpStatus.FORBIDDEN });
      if (SECURITY_CONFIG.registration.requireEmailVerification && !currentUser.emailVerified) {
        throw new ApplicationError({ code: 'EMAIL_VERIFICATION_REQUIRED', status: HttpStatus.FORBIDDEN });
      }

      const currentAccount = await em.findOne(Account, {
        user: userId,
        providerId: Account.PROVIDER_CREDENTIAL,
      }, { refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!currentAccount?.password || currentAccount.password !== account.password) {
        throw new ApplicationError({ code: 'INVALID_CREDENTIALS', status: HttpStatus.UNAUTHORIZED });
      }

      currentUser.updateMetadata({
        failedLoginAttempts: 0,
        loginFailureWindowStartedAt: null,
        lockedUntil: null,
      });

      if (currentUser.twoFactorEnabled && (SECURITY_CONFIG.twoFactor.required || SECURITY_CONFIG.twoFactor.enabled)) {
        const twoFactor = await em.findOne(TwoFactor, { user: userId, verified: true }, {
          filters: false,
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!twoFactor) throw new ApplicationError({ code: 'TWO_FACTOR_SETUP_UNAVAILABLE', status: HttpStatus.UNAUTHORIZED });
        if (twoFactor.isLocked) throw new ApplicationError({ code: 'TWO_FACTOR_LOCKED', status: HttpStatus.TOO_MANY_REQUESTS });
        return {
          challenge: {
            userId,
            method: 'credential',
            rememberMe: input.rememberMe === true,
            credentialVersion: getCredentialPasswordVersion(currentAccount.password),
            authVersion: currentUser.authVersion,
            roleId: currentUser.role.id,
            roleAuthVersion: currentUser.role.authVersion,
          },
        } as const;
      }

      currentUser.updateMetadata({
        lastLoginAt: new Date(),
      });
      await em.flush();
      return { user: this.toAuthUser(currentUser), rememberMe: input.rememberMe === true } as const;
    });

    if ('challenge' in result && result.challenge) {
      const twoFactorChallengeToken = randomUUID();
      const challengeKey = AuthKvStoreKey.twoFactorLoginChallenge(twoFactorChallengeToken);
      const challengeTtlSeconds = SECURITY_CONFIG.twoFactor.challengeTtlSeconds;
      await this.kvStore.set(
        challengeKey,
        JSON.stringify({ ...result.challenge, attempts: 0 }),
        challengeTtlSeconds,
      );
      await this.kvStore.hSetAndExtendTtl(
        AuthKvStoreKey.pendingTwoFactorLoginChallenges(result.challenge.userId),
        twoFactorChallengeToken,
        '1',
        challengeTtlSeconds,
      );
      return LoginResponseDto.parse({ requiresTwoFactor: true, twoFactorChallengeToken });
    }

    const tokenPair = await this.authTokenService.login(result.user, { rememberMe: result.rememberMe });
    return LoginResponseDto.parse({
      accessToken: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken,
      requiresTwoFactor: false,
    });
  }

  private toAuthUser(user: User): AuthUser {
    return {
      id: user.id,
      authVersion: user.authVersion,
      emailVerified: user.emailVerified,
      phoneNumberVerified: user.phoneNumberVerified,
      twoFactorEnabled: user.twoFactorEnabled,
      isDeleted: user.isDeleted,
      isBanned: user.isBanned,
      isLocked: user.isLocked,
      role: user.role
        ? {
          id: user.role.id,
          code: user.role.code,
          permissions: user.role.permissions ?? [],
          authVersion: user.role.authVersion,
        }
        : null,
    };
  }

  private async verifyCredentialPassword(value: string, encodedHash?: string): Promise<boolean> {
    if (Buffer.byteLength(value, 'utf8') > SECURITY_CONFIG.password.passwordMaxBytes) return false;
    const hash = encodedHash ?? await this.dummyPasswordHash;
    const matches = await verifyPassword(value, hash);
    return Boolean(encodedHash && matches);
  }
}

function getCurrentFailureAttempts(user: User, now = Date.now()): number {
  const lockedUntil = user.metadata?.lockedUntil;
  if (lockedUntil && lockedUntil.getTime() <= now) return 0;
  const windowStartedAt = user.metadata?.loginFailureWindowStartedAt;
  const failureWindowMinutes = SECURITY_CONFIG.lockout.failureWindowMinutes;
  if (failureWindowMinutes > 0 && (!windowStartedAt || windowStartedAt.getTime() + TimeUtil.ms.minute(failureWindowMinutes) <= now)) return 0;
  return user.metadata?.failedLoginAttempts ?? 0;
}

function getFailureWindowStartedAt(user: User, now: number): Date {
  const windowStartedAt = user.metadata?.loginFailureWindowStartedAt;
  const lockedUntil = user.metadata?.lockedUntil;
  const failureWindowMinutes = SECURITY_CONFIG.lockout.failureWindowMinutes;
  if (failureWindowMinutes <= 0 || (lockedUntil && lockedUntil.getTime() <= now) || !windowStartedAt || windowStartedAt.getTime() + TimeUtil.ms.minute(failureWindowMinutes) <= now) {
    return new Date(now);
  }
  return windowStartedAt;
}

function invalidCredentials(): ApplicationError {
  return new ApplicationError({ code: 'INVALID_CREDENTIALS', status: HttpStatus.UNAUTHORIZED });
}
