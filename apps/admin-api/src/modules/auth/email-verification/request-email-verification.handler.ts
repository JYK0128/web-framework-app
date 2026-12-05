import { randomBytes, randomUUID } from 'node:crypto';

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, QueryBus } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';
import { hashWithSecret } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { AuthEventOutboxService } from '~/core/auth-event-outbox.service';
import { User } from '~/core/database/entities/auth';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { EmailVerificationEvent } from '~/modules/auth/email-verification/email-verification.event';
import { RequestEmailVerificationCommand } from '~/modules/auth/email-verification/request-email-verification.command';
import { RequestEmailVerificationResponseDto } from '~/modules/auth/email-verification/request-email-verification.response.dto';
import { CheckAdminEmailConfigQuery } from '~/modules/system-config/admin-email/check-admin-email-config.query';

@Injectable()
@CommandHandler(RequestEmailVerificationCommand)
export class RequestEmailVerificationHandler implements ICommandHandler<RequestEmailVerificationCommand, RequestEmailVerificationResponseDto> {
  private readonly logger = new Logger(RequestEmailVerificationHandler.name);

  constructor(
    private readonly queryBus: QueryBus,
    private readonly em: AppEntityManager,
    private readonly kvStore: KvStore,
    private readonly outbox: AuthEventOutboxService,
  ) {}

  async execute(command: RequestEmailVerificationCommand): Promise<RequestEmailVerificationResponseDto> {
    const identity = this.identify(command);
    if (!await this.allowEmailRequest(identity.emailHash)) return RequestEmailVerificationResponseDto.parse({ accepted: true });
    const user = await this.verify(identity);
    if (user) await this.process(user);
    return RequestEmailVerificationResponseDto.parse({ accepted: true });
  }

  private async allowEmailRequest(emailHash: string): Promise<boolean> {
    const key = AuthKvStoreKey.emailRequestRateLimit(emailHash);
    const result = await this.kvStore.incrementWithBlock(
      `${key}:requests`,
      `${key}:blocked`,
      SECURITY_CONFIG.rateLimit.emailRequestWindowMilliseconds,
      SECURITY_CONFIG.rateLimit.emailRequestMaxRequests,
      SECURITY_CONFIG.rateLimit.emailRequestBlockMilliseconds,
    );
    return !result.blocked;
  }

  private identify(command: RequestEmailVerificationCommand): { emailHash: string } {
    const email = command.input.email.trim().toLowerCase();
    return { emailHash: hashWithSecret(email, env.PII_HASH_KEY) };
  }

  private async verify(identity: { emailHash: string }): Promise<{ user: User, profile: NonNullable<User['profile']> } | null> {
    if (!SECURITY_CONFIG.registration.requireEmailVerification) return null;
    await this.queryBus.execute(new CheckAdminEmailConfigQuery());

    const user = await this.em.findOne(User, { profile: { emailHash: identity.emailHash } }, { populate: ['profile'], filters: false });
    if (!user || user.isDeleted || user.emailVerified) return null;
    const profile = user.profile;
    if (!profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });
    return { user, profile };
  }

  private async process({ user, profile }: { user: User, profile: NonNullable<User['profile']> }): Promise<void> {
    const challengeId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const ttlMinutes = SECURITY_CONFIG.registration.emailVerificationTokenTtlMinutes;
    const key = AuthKvStoreKey.emailVerificationChallenge(challengeId);
    const ttlSeconds = TimeUtil.s.minute(ttlMinutes);

    try {
      await this.kvStore.set(key, {
        userId: user.id,
        authVersion: user.authVersion,
        emailHash: profile.emailHash,
        emailEncrypted: profile.emailEncrypted,
        token,
      }, ttlSeconds);
      await this.kvStore.hSetAndExtendTtl(AuthKvStoreKey.pendingEmailVerificationChallenges(user.id), challengeId, key, ttlSeconds);
      this.outbox.enqueue(this.em, new EmailVerificationEvent(challengeId, ttlMinutes));
      await this.em.flush();
      await this.outbox.dispatchPendingSafely(this.em.fork());
    }
    catch (error) {
      try {
        await this.kvStore.del(key);
        await this.kvStore.hDel(AuthKvStoreKey.pendingEmailVerificationChallenges(user.id), challengeId);
      }
      catch (cleanupError) {
        this.logger.error(`Email verification challenge cleanup failed. Error type: ${getErrorType(cleanupError)}`);
      }
      this.logger.warn(`Email verification event enqueue failed. Error type: ${getErrorType(error)}`);
    }
  }
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
