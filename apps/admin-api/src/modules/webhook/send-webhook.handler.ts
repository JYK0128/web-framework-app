import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { WebhookDeliveryOutbox } from '~/core/database/entities/webhook-delivery-outbox.entity';
import { SystemContext } from '~/core/system.context';
import { WebhookConfigDto } from '~/modules/system-config/webhook/webhook-config.dto';
import { SendWebhookCommand } from '~/modules/webhook/send-webhook.command';
import { SendWebhookResponseDto } from '~/modules/webhook/send-webhook.response.dto';

const EVENT_WEBHOOK_DEDUPE_TTL_SECONDS = 14 * 24 * 60 * 60;

@Injectable()
@CommandHandler(SendWebhookCommand)
export class SendWebhookHandler implements ICommandHandler<SendWebhookCommand, SendWebhookResponseDto> {
  constructor(
    private readonly systemContext: SystemContext,
    private readonly em: AppEntityManager,
  ) {}

  async execute({ input }: SendWebhookCommand): Promise<SendWebhookResponseDto> {
    const { webhook: configuredWebhook } = await this.systemContext.getConfig();
    const webhook = WebhookConfigDto.parse(configuredWebhook).validate();
    if (input.alert && input.cooldownKey !== `support-unanswered:${input.alert.roomId}`) {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    }
    const hasWebhook = webhook.enabled && Boolean(webhook.webhookUrl.trim());
    if (!hasWebhook && !input.alert) {
      return SendWebhookResponseDto.parse({ accepted: false });
    }

    const manager = this.em.fork();
    const accepted = await manager.transactional(async (transactionalEm) => {
      if (input.cooldownKey) {
        const cooldownSeconds = input.cooldownKey.startsWith('support-unanswered:')
          ? webhook.cooldownMinutes * 60
          : EVENT_WEBHOOK_DEDUPE_TTL_SECONDS;
        const reserved = await transactionalEm.execute<{ key: string }[]>(`
          insert into "webhook_cooldown" ("key", "expiresAt")
          select ?, now() + (? * interval '1 second')
          where not exists (
            select 1 from "webhook_delivery_outbox"
            where "cooldownKey" = ? and "publishedAt" is null and "failedAt" is null
          )
          on conflict ("key") do update
            set "expiresAt" = excluded."expiresAt"
          where "webhook_cooldown"."expiresAt" <= now()
            and not exists (
              select 1 from "webhook_delivery_outbox"
              where "cooldownKey" = ? and "publishedAt" is null and "failedAt" is null
            )
          returning "key"
        `, [input.cooldownKey, cooldownSeconds, input.cooldownKey, input.cooldownKey], 'all');
        if (reserved.length === 0) return false;
      }

      transactionalEm.persist(transactionalEm.create(WebhookDeliveryOutbox, {
        title: input.title,
        text: input.text,
        cooldownKey: input.cooldownKey ?? null,
        alert: input.alert
          ? { type: 'support.unanswered', ...input.alert, createdAt: new Date().toISOString() }
          : null,
      }));
      await transactionalEm.flush();
      return true;
    });

    return SendWebhookResponseDto.parse({ accepted });
  }
}
