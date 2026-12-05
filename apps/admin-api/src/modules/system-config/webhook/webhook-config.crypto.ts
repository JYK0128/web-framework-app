import { HttpStatus } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';
import { decrypt, encrypt, isEncrypted } from '@pkg/shared/server';

import { env } from '~/env';
import { WebhookConfigDto } from '~/modules/system-config/webhook/webhook-config.dto';

export function decryptWebhookConfig(value: unknown): WebhookConfigDto {
  const config = WebhookConfigDto.parse(value);
  const storedWebhookUrl = config.webhookUrl ?? '';
  if (storedWebhookUrl && !isEncrypted(storedWebhookUrl)) {
    throw new ApplicationError({ code: 'INTERNAL_SERVER_ERROR', status: HttpStatus.INTERNAL_SERVER_ERROR });
  }
  let webhookUrl = '';
  if (storedWebhookUrl) {
    try {
      webhookUrl = decrypt(storedWebhookUrl, env.ADMIN_WEBHOOK_ENCRYPTION_KEY);
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'INTERNAL_SERVER_ERROR', status: HttpStatus.INTERNAL_SERVER_ERROR });
    }
  }
  return WebhookConfigDto.parse({ ...config, webhookUrl }).validate();
}

export function encryptWebhookConfig(value: unknown): WebhookConfigDto {
  const config = WebhookConfigDto.parse(value).validate();
  const webhookUrl = config.webhookUrl ? encrypt(config.webhookUrl, env.ADMIN_WEBHOOK_ENCRYPTION_KEY) : '';
  return WebhookConfigDto.parse({ ...config, webhookUrl });
}
