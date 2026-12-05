import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';

import { createWebhookHttpClient } from '#webhook/webhook.config';
import { type IWebhookAdapter, type WebhookMessage, type WebhookNotificationLevel } from '#webhook/webhook.interface';
import { splitWebhookText } from '#webhook/webhook-text';

const LEVEL_COLORS: Record<WebhookNotificationLevel, number> = {
  info: 0x3b82f6, // Blue
  warn: 0xf59e0b, // Amber
  error: 0xef4444, // Red
};

@Injectable()
export class DiscordWebhookAdapter implements IWebhookAdapter {
  private readonly client = createWebhookHttpClient();

  readonly providerName = 'discord';
  private readonly logger = new Logger(DiscordWebhookAdapter.name);
  async send(message: WebhookMessage): Promise<void> {
    const webhookUrl = message.webhookUrl;

    const level = message.level ?? 'info';
    const color = LEVEL_COLORS[level];

    const fields: Array<{ name: string, value: string, inline?: boolean }> = [];

    if (message.sections) {
      for (const section of message.sections) {
        fields.push({ name: section.label, value: section.value, inline: false });
      }
    }

    if (message.fields) {
      for (const f of message.fields) {
        fields.push({ name: f.label, value: f.value, inline: true });
      }
    }

    const descriptions = message.text ? splitWebhookText(message.text, 4096) : [];
    const embeds: Record<string, unknown>[] = (descriptions.length > 0 ? descriptions : ['']).map((description, index) => ({
      ...(index === 0 ? { title: message.title, fields } : {}),
      ...(description ? { description } : {}),
      color,
    }));

    if (message.action) embeds[0].url = message.action.url;
    if (message.footer) embeds.at(-1)!.footer = { text: message.footer };

    this.logger.log('[Discord Webhook] 웹훅 전송 요청');
    let res: { status: number, data: unknown };
    try {
      res = await this.client.post(webhookUrl, { embeds });
    }
    catch (err) {
      this.logger.error(`Discord webhook request failed. Error type: ${err instanceof Error ? err.name : 'UnknownError'}`);
      throw ApplicationError.from(err, { code: 'WEBHOOK_SEND_FAILED', status: HttpStatus.BAD_GATEWAY });
    }

    if (res.status < 200 || res.status >= 300) {
      this.logger.warn(`Discord webhook responded with status ${res.status}`);
      throw new ApplicationError({ code: 'WEBHOOK_SEND_FAILED', status: HttpStatus.BAD_GATEWAY });
    }

    this.logger.log('[Discord Webhook] 웹훅 전송 성공');
  }
}
