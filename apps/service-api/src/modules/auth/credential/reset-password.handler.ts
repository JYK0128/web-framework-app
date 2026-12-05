import { randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { getCredentialPasswordVersion, type IUserAuthService, updateCredentialPassword, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError } from '@pkg/shared/common';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, Profile, User } from '~/core/database/entities/auth';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { ResetPasswordCommand } from '~/modules/auth/credential/reset-password.command';
import { ResetPasswordResponseDto } from '~/modules/auth/credential/reset-password.response.dto';

type PasswordResetRecord = { userId: string, authVersion: number, emailHash: string, token: string, credentialVersion: string };
const PROCESSING_LOCK_TTL_SECONDS = 60;

@Injectable()
@CommandHandler(ResetPasswordCommand)
export class ResetPasswordHandler implements ICommandHandler<ResetPasswordCommand, ResetPasswordResponseDto> {
  private readonly logger = new Logger(ResetPasswordHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly kv: KvStore, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: ResetPasswordCommand): Promise<ResetPasswordResponseDto> {
    if (!SECURITY_CONFIG.credentialAvailable) throw invalidToken();
    const { challengeId, token, newPassword } = command.input;
    const key = AuthKvStoreKey.passwordResetChallenge(challengeId);
    const pending = await this.kv.get<PasswordResetRecord>(key);
    if (!pending || pending.token !== token || !isAuthVersion(pending.authVersion) || !isCredentialVersion(pending.credentialVersion)) throw invalidToken();
    const ttlSeconds = await this.kv.getTtlSeconds(key);
    if (ttlSeconds === null || ttlSeconds <= 0) throw invalidToken();
    const lockKey = `${key}:processing`;
    const lockId = randomUUID();
    if (!await this.kv.setIfAbsent(lockKey, lockId, Math.min(ttlSeconds, PROCESSING_LOCK_TTL_SECONDS))) throw invalidToken();

    try {
      await this.em.transactional(async (em) => {
        const user = await em.findOne(User, { id: pending.userId }, {
          filters: false,
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!user || user.isDeleted || user.authVersion !== pending.authVersion) throw invalidToken();
        if (!await em.findOne(Profile, { user: user.id, emailHash: pending.emailHash })) throw invalidToken();

        const account = await em.findOne(Account, { user: user.id, providerId: Account.PROVIDER_CREDENTIAL }, {
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!account?.password || getCredentialPasswordVersion(account.password) !== pending.credentialVersion) throw invalidToken();

        await updateCredentialPassword(account, newPassword, SECURITY_CONFIG.password);
        user.authVersion += 1;
        user.updateMetadata({ failedLoginAttempts: 0, loginFailureWindowStartedAt: null, lockedUntil: null });
        await em.flush();
      });

      await this.consumeChallengeAfterCommit(key, token, challengeId, pending.userId);
      try {
        await this.userAuthService.purgeUserTokenStore(pending.userId);
      }
      catch (error) {
        this.logger.warn(`Password reset committed but refresh-token cleanup failed. Error type: ${getErrorType(error)}`);
      }
      return ResetPasswordResponseDto.ok();
    }
    finally {
      try {
        await this.kv.delIfValue(lockKey, lockId);
      }
      catch (error) {
        this.logger.warn(`Password reset processing lock cleanup failed. Error type: ${getErrorType(error)}`);
      }
    }
  }

  private async consumeChallengeAfterCommit(key: string, token: string, challengeId: string, userId: string): Promise<void> {
    try {
      const consumed = await this.kv.getAndDelete<PasswordResetRecord>(key);
      if (!consumed || consumed.token !== token) {
        this.logger.warn('Password reset committed but its challenge was already absent or changed.');
      }
      await this.kv.hDel(AuthKvStoreKey.pendingPasswordResetChallenges(userId), challengeId);
    }
    catch (error) {
      this.logger.warn(`Password reset committed but challenge cleanup failed. Error type: ${getErrorType(error)}`);
    }
  }
}

function invalidToken(): ApplicationError {
  return new ApplicationError({ code: 'INVALID_PASSWORD_RESET_TOKEN', status: HttpStatus.BAD_REQUEST });
}

function isCredentialVersion(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

function isAuthVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
