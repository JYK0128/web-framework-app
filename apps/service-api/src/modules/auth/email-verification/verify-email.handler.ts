import { randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { VerifyEmailCommand } from '~/modules/auth/email-verification/verify-email.command';
import { VerifyEmailResponseDto } from '~/modules/auth/email-verification/verify-email.response.dto';

type EmailVerificationRecord = { userId: string, authVersion: number, emailHash: string, token: string };
const PROCESSING_LOCK_TTL_SECONDS = 60;

@Injectable()
@CommandHandler(VerifyEmailCommand)
export class VerifyEmailHandler implements ICommandHandler<VerifyEmailCommand, VerifyEmailResponseDto> {
  private readonly logger = new Logger(VerifyEmailHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly kv: KvStore,
  ) {}

  async execute(command: VerifyEmailCommand): Promise<VerifyEmailResponseDto> {
    const identity = await this.identify(command);
    const verified = this.verify(identity);
    const ttlSeconds = await this.kv.getTtlSeconds(verified.key);
    if (ttlSeconds === null || ttlSeconds <= 0) throw this.invalidEmailToken();
    const lockKey = `${verified.key}:processing`;
    const lockId = randomUUID();
    if (!await this.kv.setIfAbsent(lockKey, lockId, Math.min(ttlSeconds, PROCESSING_LOCK_TTL_SECONDS))) throw this.invalidEmailToken();
    try {
      await this.process(verified);
    }
    finally {
      try {
        await this.kv.delIfValue(lockKey, lockId);
      }
      catch (error) {
        this.logger.warn(`Email verification processing lock cleanup failed. Error type: ${getErrorType(error)}`);
      }
    }
    return VerifyEmailResponseDto.ok();
  }

  private async identify(command: VerifyEmailCommand): Promise<{ challengeId: string, key: string, token: string, record: EmailVerificationRecord | null }> {
    const { challengeId, token } = command.input;
    const key = AuthKvStoreKey.emailVerificationChallenge(challengeId);
    return { challengeId, key, token, record: await this.kv.get<EmailVerificationRecord>(key) };
  }

  private verify(identity: { challengeId: string, key: string, token: string, record: EmailVerificationRecord | null }): { challengeId: string, key: string, token: string, record: EmailVerificationRecord } {
    const token = identity.token;
    if (!identity.record || !token || identity.record.token !== token) throw this.invalidEmailToken();
    return { challengeId: identity.challengeId, key: identity.key, token, record: identity.record };
  }

  private async process(verified: { challengeId: string, key: string, token: string, record: EmailVerificationRecord }): Promise<void> {
    await this.em.transactional(async (em) => {
      const user = await em.findOne(User, {
        id: verified.record.userId,
        profile: { emailHash: verified.record.emailHash },
      }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!user || user.isDeleted || user.authVersion !== verified.record.authVersion) throw this.invalidEmailToken();
      user.emailVerified = true;
    });

    // Consume only after the database commit. If Redis is unavailable, the valid link
    // remains retryable and setting emailVerified again is safe.
    const consumed = await this.kv.getAndDelete<EmailVerificationRecord>(verified.key);
    if (consumed && consumed.token !== verified.token) throw this.invalidEmailToken();
    try {
      await this.kv.hDel(AuthKvStoreKey.pendingEmailVerificationChallenges(verified.record.userId), verified.challengeId);
    }
    catch (error) {
      this.logger.warn(`Email verification completed but challenge index cleanup failed. Error type: ${getErrorType(error)}`);
    }
  }

  private invalidEmailToken(): ApplicationError {
    return new ApplicationError({ code: 'INVALID_EMAIL_VERIFICATION_TOKEN', status: HttpStatus.BAD_REQUEST });
  }
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
