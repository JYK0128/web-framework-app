import { Migration } from '@mikro-orm/migrations';
import { decrypt, encrypt, isEncrypted } from '@pkg/shared/server';

import { env } from '~/env';

type SystemConfigRow = { value: unknown };
type WebhookConfigValue = { webhookUrl?: unknown, [key: string]: unknown };

export class Migration20261107100000EncryptAdminWebhookUrl extends Migration {
  override async up(): Promise<void> {
    const [row] = await this.execute('select "value" from "system_config" where "code" = ?', ['webhook']) as SystemConfigRow[];
    if (!row) return;
    const value = parseWebhookValue(row.value);
    const webhookUrl = value.webhookUrl;
    if (webhookUrl === undefined || webhookUrl === null || webhookUrl === '') return;
    if (typeof webhookUrl !== 'string') throw new Error('Cannot encrypt malformed admin webhook URL');
    if (isEncrypted(webhookUrl)) {
      decrypt(webhookUrl, env.ADMIN_WEBHOOK_ENCRYPTION_KEY);
      return;
    }

    value.webhookUrl = encrypt(webhookUrl, env.ADMIN_WEBHOOK_ENCRYPTION_KEY);
    await this.execute('update "system_config" set "value" = ?::jsonb where "code" = ?', [JSON.stringify(value), 'webhook']);
  }

  override async down(): Promise<void> {
    throw new Error('This migration is irreversible because the encrypted webhook URL cannot be restored to plaintext.');
  }
}

function parseWebhookValue(value: unknown): WebhookConfigValue {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    }
    catch {
      throw new Error('Cannot encrypt malformed admin webhook configuration');
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Cannot encrypt malformed admin webhook configuration');
  }
  return value as WebhookConfigValue;
}
