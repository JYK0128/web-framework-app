import { Logger } from '@nestjs/common';
import { EventsHandler, type IEventHandler, QueryBus } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { BrokerConsumer, EVENT_BROKER } from '@pkg/server-core/event-broker';
import { KvStore } from '@pkg/server-core/kv-store';
import { NotificationService } from '@pkg/server-core/notification';
import { decrypt } from '@pkg/shared/server';

import { SECURITY_CONFIG, SERVICE_ID } from '~/app.config';
import { User } from '~/core/database/entities/auth';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { PasswordResetEmailEvent } from '~/modules/auth/credential/password-reset-email.event';
import { deliverAuthEmailOnce } from '~/modules/auth/email-notification-delivery';
import { GetAdminSmtpConfigQuery } from '~/modules/system-config/admin-email/get-admin-smtp-config.query';

type PasswordResetRecord = { userId: string, authVersion: number, emailHash: string, emailEncrypted: string, token: string };

@EventsHandler(PasswordResetEmailEvent)
@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: `${SERVICE_ID}-auth-email-notification` })
export class PasswordResetEmailHandler implements IEventHandler<PasswordResetEmailEvent> {
  private readonly logger = new Logger(PasswordResetEmailHandler.name);

  constructor(
    private readonly queryBus: QueryBus,
    private readonly kvStore: KvStore,
    private readonly notifications: NotificationService,
    private readonly em: AppEntityManager,
  ) {}

  async handle(event: PasswordResetEmailEvent): Promise<void> {
    const record = await this.kvStore.get<PasswordResetRecord>(AuthKvStoreKey.passwordResetChallenge(event.challengeId));
    if (!record) return;
    if (!record.userId || !record.emailHash) {
      await this.kvStore.del(AuthKvStoreKey.passwordResetChallenge(event.challengeId));
      return;
    }
    const user = await this.em.findOne(User, { id: record.userId, profile: { emailHash: record.emailHash } }, { filters: false });
    if (!user || user.isDeleted || user.authVersion !== record.authVersion) {
      await this.kvStore.del(AuthKvStoreKey.passwordResetChallenge(event.challengeId));
      await this.kvStore.hDel(AuthKvStoreKey.pendingPasswordResetChallenges(record.userId), event.challengeId);
      return;
    }

    const resetUrl = new URL('/reset-password', env.APP_BASE_URL);
    resetUrl.searchParams.set('challengeId', event.challengeId);
    resetUrl.searchParams.set('token', record.token);
    await deliverAuthEmailOnce(
      this.kvStore,
      AuthKvStoreKey.passwordResetChallenge(event.challengeId),
      SECURITY_CONFIG.token.passwordResetTokenTtlMinutes * 60,
      this.logger,
      async () => {
        try {
          const config = await this.queryBus.execute(new GetAdminSmtpConfigQuery());
          await this.notifications.send({
            channel: 'email',
            message: {
              to: decrypt(record.emailEncrypted, env.PII_ENCRYPTION_KEY),
              subject: '비밀번호 재설정',
              text: `아래 링크에서 비밀번호를 재설정해 주세요. 링크는 ${SECURITY_CONFIG.token.passwordResetTokenTtlMinutes}분 동안 유효합니다.\n${resetUrl.toString()}`,
            },
            config,
          });
        }
        catch (error) {
          this.logger.error(`Could not send password reset message. Error type: ${getErrorType(error)}`);
          throw error;
        }
      },
    );
  }
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
