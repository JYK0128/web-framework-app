import { Logger } from '@nestjs/common';
import { EventsHandler, type IEventHandler, QueryBus } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { BrokerConsumer, EVENT_BROKER } from '@pkg/server-core/event-broker';
import { KvStore } from '@pkg/server-core/kv-store';
import { NotificationService } from '@pkg/server-core/notification';
import { decrypt } from '@pkg/shared/server';

import { SERVICE_ID } from '~/app.config';
import { User } from '~/core/database/entities/auth';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { deliverAuthEmailOnce } from '~/modules/auth/email-notification-delivery';
import { EmailVerificationEvent } from '~/modules/auth/email-verification/email-verification.event';
import { GetAdminSmtpConfigQuery } from '~/modules/system-config/admin-email/get-admin-smtp-config.query';

type EmailVerificationRecord = { userId: string, authVersion: number, emailHash: string, emailEncrypted: string, token: string };

@EventsHandler(EmailVerificationEvent)
@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: `${SERVICE_ID}-auth-email-notification` })
export class EmailVerificationHandler implements IEventHandler<EmailVerificationEvent> {
  private readonly logger = new Logger(EmailVerificationHandler.name);

  constructor(
    private readonly queryBus: QueryBus,
    private readonly kvStore: KvStore,
    private readonly notifications: NotificationService,
    private readonly em: AppEntityManager,
  ) {}

  async handle(event: EmailVerificationEvent): Promise<void> {
    const record = await this.kvStore.get<EmailVerificationRecord>(AuthKvStoreKey.emailVerificationChallenge(event.challengeId));
    if (!record) return;
    if (!record.userId || !record.emailHash) {
      await this.kvStore.del(AuthKvStoreKey.emailVerificationChallenge(event.challengeId));
      return;
    }
    const user = await this.em.findOne(User, { id: record.userId, profile: { emailHash: record.emailHash } }, { filters: false });
    if (!user || user.isDeleted || user.authVersion !== record.authVersion) {
      await this.kvStore.del(AuthKvStoreKey.emailVerificationChallenge(event.challengeId));
      await this.kvStore.hDel(AuthKvStoreKey.pendingEmailVerificationChallenges(record.userId), event.challengeId);
      return;
    }

    const verificationUrl = new URL('/verify-email', env.APP_BASE_URL);
    verificationUrl.searchParams.set('challengeId', event.challengeId);
    verificationUrl.searchParams.set('token', record.token);
    await deliverAuthEmailOnce(
      this.kvStore,
      AuthKvStoreKey.emailVerificationChallenge(event.challengeId),
      event.ttlMinutes * 60,
      this.logger,
      async () => {
        try {
          const config = await this.queryBus.execute(new GetAdminSmtpConfigQuery());
          await this.notifications.send({
            channel: 'email',
            message: {
              to: decrypt(record.emailEncrypted, env.PII_ENCRYPTION_KEY),
              subject: '이메일 주소 인증',
              text: `아래 링크에서 이메일 인증을 완료해 주세요. 링크는 ${event.ttlMinutes}분 동안 유효합니다.\n${verificationUrl.toString()}`,
            },
            config,
          });
        }
        catch (error) {
          this.logger.error(`Could not send email verification message. Error type: ${getErrorType(error)}`);
          throw error;
        }
      },
    );
  }
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
