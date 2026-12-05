import { randomUUID } from 'node:crypto';

import { RequestContext } from '@mikro-orm/core';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { RealtimeService } from '@pkg/server-core/realtime';
import { WebhookService } from '@pkg/server-core/webhook';
import { z } from 'zod';

import { SystemContext, type SystemContextConfig } from '~/core/system.context';
import { SUPPORT_UNANSWERED_ALERT_TOPIC } from '~/modules/alert/alerts.constants';
import { WebhookConfigDto } from '~/modules/system-config/webhook/webhook-config.dto';

interface ClaimedWebhookDelivery {
  id: string
  title: string
  text: string
  alert: unknown
  attempts: number
  webhookSentAt: Date | null
  alertPublishedAt: Date | null
}
type DeliveryResult = { failed: false } | { failed: true, error: unknown };

const ALERT_SCHEMA = z.object({
  type: z.literal('support.unanswered'),
  roomId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  elapsedMinutes: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
});
const BATCH_SIZE = 20;
const CLAIM_LEASE_SECONDS = 300;
const PUBLISHED_RETENTION_DAYS = 14;
const MAX_DELIVERY_ATTEMPTS = 12;

@Injectable()
export class WebhookDeliveryScheduler {
  private readonly logger = new Logger(WebhookDeliveryScheduler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly systemContext: SystemContext,
    private readonly webhooks: WebhookService,
    private readonly realtime: RealtimeService,
  ) {}

  @Cron(CronExpression.EVERY_5_SECONDS, { waitForCompletion: true })
  async dispatch(): Promise<void> {
    try {
      const em = this.em.fork();
      const lockToken = randomUUID();
      const rows = await em.execute<ClaimedWebhookDelivery[]>(`
        with candidates as (
          select "id"
          from "webhook_delivery_outbox"
          where "publishedAt" is null and "failedAt" is null
            and "availableAt" <= now()
            and ("lockedUntil" is null or "lockedUntil" <= now())
          order by "createdAt" asc, "id" asc
          limit ?
          for update skip locked
        )
        update "webhook_delivery_outbox" as outbox
        set "lockToken" = ?, "lockedUntil" = now() + (? * interval '1 second')
        from candidates
        where outbox."id" = candidates."id"
        returning outbox."id", outbox."title", outbox."text", outbox."alert", outbox."attempts",
          outbox."webhookSentAt", outbox."alertPublishedAt"
      `, [BATCH_SIZE, lockToken, CLAIM_LEASE_SECONDS], 'all');

      let config: Promise<SystemContextConfig> | undefined;
      const getConfig = () => config ??= RequestContext.create(em, () => this.systemContext.getConfig());
      await Promise.all(rows.map((row) => this.deliver(em.fork(), row, lockToken, getConfig)));
    }
    catch (error) {
      this.logger.error(`Webhook delivery dispatch failed. Error type: ${errorType(error)}`);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, { waitForCompletion: true })
  async prune(): Promise<void> {
    try {
      const em = this.em.fork();
      await em.execute(`
        delete from "webhook_delivery_outbox"
        where "publishedAt" < now() - (? * interval '1 day')
           or "failedAt" < now() - (? * interval '1 day')
      `, [PUBLISHED_RETENTION_DAYS, PUBLISHED_RETENTION_DAYS], 'run');
      await em.execute(`
        delete from "webhook_cooldown" as cooldown
        where cooldown."expiresAt" <= now()
          and not exists (
            select 1 from "webhook_delivery_outbox" as outbox
            where outbox."cooldownKey" = cooldown."key" and outbox."publishedAt" is null and outbox."failedAt" is null
          )
      `, [], 'run');
    }
    catch (error) {
      this.logger.error(`Webhook delivery cleanup failed. Error type: ${errorType(error)}`);
    }
  }

  private async deliver(em: AppEntityManager, row: ClaimedWebhookDelivery, lockToken: string, getConfig: () => Promise<SystemContextConfig>): Promise<void> {
    try {
      const alertResult = await this.deliverAlert(em, row, lockToken);
      const webhookResult = await this.deliverWebhook(em, row, lockToken, getConfig);
      if (alertResult.failed) throw alertResult.error;
      if (webhookResult.failed) throw webhookResult.error;

      await em.execute(`
        update "webhook_delivery_outbox"
        set "publishedAt" = now(), "lockToken" = null, "lockedUntil" = null, "lastErrorType" = null
        where "id" = ? and "lockToken" = ? and "publishedAt" is null
      `, [row.id, lockToken], 'run');
    }
    catch (error) {
      const errorTypeValue = errorType(error).slice(0, 100);
      const exhausted = row.attempts + 1 >= MAX_DELIVERY_ATTEMPTS;
      try {
        await em.execute(`
          update "webhook_delivery_outbox"
          set "attempts" = "attempts" + 1,
              "failedAt" = case when "attempts" + 1 >= ? then now() else null end,
              "availableAt" = now() + (least(3600, power(2, least("attempts", 12))) * interval '1 second'),
              "lockToken" = null,
              "lockedUntil" = null,
              "lastErrorType" = ?
          where "id" = ? and "lockToken" = ? and "publishedAt" is null
        `, [MAX_DELIVERY_ATTEMPTS, errorTypeValue, row.id, lockToken], 'run');
      }
      catch (stateError) {
        this.logger.error(`Failed to update webhook delivery retry state. Delivery ID: ${row.id}, Error type: ${errorType(stateError)}`);
      }
      this.logger.error(`Webhook delivery ${exhausted ? 'exhausted retries' : 'failed'}. Delivery ID: ${row.id}, Attempt: ${row.attempts + 1}/${MAX_DELIVERY_ATTEMPTS}, Error type: ${errorTypeValue}`);
    }
  }

  private async deliverAlert(em: AppEntityManager, row: ClaimedWebhookDelivery, lockToken: string): Promise<DeliveryResult> {
    if (row.alertPublishedAt || row.alert === null) return { failed: false };
    try {
      const alert = ALERT_SCHEMA.parse(row.alert);
      await this.realtime.publishSSE(SUPPORT_UNANSWERED_ALERT_TOPIC, { type: alert.type, data: alert });
      await em.execute(`
        update "webhook_delivery_outbox"
        set "alertPublishedAt" = ?
        where "id" = ? and "lockToken" = ? and "publishedAt" is null
      `, [new Date(), row.id, lockToken], 'run');
      return { failed: false };
    }
    catch (error) {
      return { failed: true, error };
    }
  }

  private async deliverWebhook(em: AppEntityManager, row: ClaimedWebhookDelivery, lockToken: string, getConfig: () => Promise<SystemContextConfig>): Promise<DeliveryResult> {
    if (row.webhookSentAt) return { failed: false };
    try {
      const { webhook: configuredWebhook } = await getConfig();
      const webhook = WebhookConfigDto.parse(configuredWebhook).validate();
      if (webhook.enabled && webhook.webhookUrl.trim()) {
        await this.webhooks.send({
          type: webhook.type,
          webhookUrl: webhook.webhookUrl.trim(),
          title: row.title,
          text: row.text,
        });
      }
      await em.execute(`
        update "webhook_delivery_outbox"
        set "webhookSentAt" = ?
        where "id" = ? and "lockToken" = ? and "publishedAt" is null
      `, [new Date(), row.id, lockToken], 'run');
      return { failed: false };
    }
    catch (error) {
      return { failed: true, error };
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
