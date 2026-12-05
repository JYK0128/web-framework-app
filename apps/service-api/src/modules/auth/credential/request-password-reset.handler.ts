import { randomBytes, randomUUID } from 'node:crypto';

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { getCredentialPasswordVersion } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';
import { hashWithSecret } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, User } from '~/core/database/entities/auth';
import { EventOutboxService } from '~/core/event-outbox.service';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { PasswordResetEmailEvent } from '~/modules/auth/credential/password-reset-email.event';
import { RequestPasswordResetCommand } from '~/modules/auth/credential/request-password-reset.command';
import { RequestPasswordResetResponseDto } from '~/modules/auth/credential/request-password-reset.response.dto';
import { ensureEmailNotificationConfigured } from '~/modules/system-config/notification/service-email-config.helper';
import { SystemContext } from '~/modules/system-config/system.context';

@Injectable()
@CommandHandler(RequestPasswordResetCommand)
export class RequestPasswordResetHandler implements ICommandHandler<RequestPasswordResetCommand, RequestPasswordResetResponseDto> {
  private readonly logger = new Logger(RequestPasswordResetHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly kv: KvStore,
    private readonly systemContext: SystemContext,
    private readonly outbox: EventOutboxService,
  ) {}

  async execute(command: RequestPasswordResetCommand): Promise<RequestPasswordResetResponseDto> {
    const identity = this.identify(command);
    const verified = await this.verify(identity);
    if (verified && await this.allowEmailRequest(identity.emailHash)) await this.process(verified);
    return RequestPasswordResetResponseDto.parse({ accepted: true });
  }

  private async allowEmailRequest(emailHash: string): Promise<boolean> {
    const key = AuthKvStoreKey.emailRequestRateLimit(emailHash);
    const result = await this.kv.incrementWithBlock(
      `${key}:requests`,
      `${key}:blocked`,
      SECURITY_CONFIG.rateLimit.emailRequestWindowMilliseconds,
      SECURITY_CONFIG.rateLimit.emailRequestMaxRequests,
      SECURITY_CONFIG.rateLimit.emailRequestBlockMilliseconds,
    );
    return !result.blocked;
  }

  private identify(command: RequestPasswordResetCommand): { emailHash: string, phoneNumberHash: string } {
    const email = command.input.email.trim().toLowerCase();
    return {
      emailHash: hashWithSecret(email, env.PII_HASH_KEY),
      phoneNumberHash: hashWithSecret(command.input.phoneNumber, env.PII_HASH_KEY),
    };
  }

  private async verify(identity: { emailHash: string, phoneNumberHash: string }): Promise<{ user: User, profile: NonNullable<User['profile']>, credentialVersion: string } | null> {
    if (!SECURITY_CONFIG.credentialAvailable) return null;
    await ensureEmailNotificationConfigured(this.systemContext);

    const user = await this.em.findOne(User, {
      profile: { emailHash: identity.emailHash, phoneNumberHash: identity.phoneNumberHash },
    }, { populate: ['profile'], filters: false });
    if (!user || user.isDeleted) return null;
    const profile = user.profile;
    if (!profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });

    const account = await this.em.findOne(Account, { user: user.id, providerId: Account.PROVIDER_CREDENTIAL });
    if (!account?.password) return null;
    return { user, profile, credentialVersion: getCredentialPasswordVersion(account.password) };
  }

  private async process({ user, profile, credentialVersion }: { user: User, profile: NonNullable<User['profile']>, credentialVersion: string }): Promise<void> {
    const challengeId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const key = AuthKvStoreKey.passwordResetChallenge(challengeId);
    const ttlSeconds = TimeUtil.s.minute(SECURITY_CONFIG.token.passwordResetTokenTtlMinutes);

    try {
      await this.kv.set(key, {
        userId: user.id,
        authVersion: user.authVersion,
        emailHash: profile.emailHash,
        emailEncrypted: profile.emailEncrypted,
        token,
        credentialVersion,
      }, ttlSeconds);
      await this.kv.hSetAndExtendTtl(AuthKvStoreKey.pendingPasswordResetChallenges(user.id), challengeId, key, ttlSeconds);
      this.outbox.enqueue(this.em, new PasswordResetEmailEvent(challengeId));
      await this.em.flush();
    }
    catch (error) {
      try {
        await this.kv.del(key);
        await this.kv.hDel(AuthKvStoreKey.pendingPasswordResetChallenges(user.id), challengeId);
      }
      catch (cleanupError) {
        this.logger.error(`Password reset challenge cleanup failed. Error type: ${getErrorType(cleanupError)}`);
      }
      this.logger.warn(`Password reset event enqueue failed. Error type: ${getErrorType(error)}`);
    }
  }
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
