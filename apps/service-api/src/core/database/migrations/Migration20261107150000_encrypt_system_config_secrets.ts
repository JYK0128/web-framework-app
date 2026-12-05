import { Migration } from '@mikro-orm/migrations';
import { decrypt, encrypt, isEncrypted } from '@pkg/shared/server';
import { isPlainObject } from 'lodash-es';

import { env } from '~/env';
import { transformNotificationSecrets } from '~/modules/system-config/notification/notification-config-secrets';

type SystemConfigRow = { value: unknown };
type ConfigTransform = (value: Record<string, unknown>) => boolean;

const OAUTH_SECRET_FIELDS = ['clientSecret'] as const;
const FAQ_AI_SECRET_FIELDS = ['googleApiKey', 'openaiApiKey', 'anthropicApiKey'] as const;

export class Migration20261107150000EncryptSystemConfigSecrets extends Migration {
  override async up(): Promise<void> {
    await this.transformConfig('notification', (value) => {
      let changed = false;
      transformNotificationSecrets(value, (secret, key) => {
        if (isEncrypted(secret)) {
          decrypt(secret, key);
          return secret;
        }
        changed = true;
        return encrypt(secret, key);
      });
      return changed;
    });
    await this.transformConfig('oauth', (value) => transformProviderSecrets(value, OAUTH_SECRET_FIELDS));
    await this.transformConfig('faqAi', (value) => transformSecretFields(value, FAQ_AI_SECRET_FIELDS));
  }

  override async down(): Promise<void> {
    throw new Error('This migration is irreversible because encrypted system configuration secrets cannot be restored to plaintext.');
  }

  private async transformConfig(code: string, transform: ConfigTransform): Promise<void> {
    const [row] = await this.execute('select "value" from "system_config" where "code" = ?', [code]) as SystemConfigRow[];
    if (!row) return;
    const value = parseConfigObject(row.value, code);
    if (!transform(value)) return;
    await this.execute('update "system_config" set "value" = ?::jsonb, "updatedAt" = now() where "code" = ?', [JSON.stringify(value), code]);
  }
}

function transformProviderSecrets(value: Record<string, unknown>, fields: readonly string[]): boolean {
  let changed = false;
  for (const providerValue of Object.values(value)) {
    if (!isPlainObject(providerValue)) continue;
    const provider = providerValue as Record<string, unknown>;
    for (const field of fields) {
      const secret = provider[field];
      if (typeof secret !== 'string' || !secret) continue;
      if (isEncrypted(secret)) {
        decrypt(secret, env.OAUTH_ENCRYPTION_KEY);
        continue;
      }
      provider[field] = encrypt(secret, env.OAUTH_ENCRYPTION_KEY);
      changed = true;
    }
  }
  return changed;
}

function transformSecretFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  let changed = false;
  for (const field of fields) {
    const secret = value[field];
    if (typeof secret !== 'string' || !secret) continue;
    if (isEncrypted(secret)) {
      decrypt(secret, env.FAQ_AI_ENCRYPTION_KEY);
      continue;
    }
    value[field] = encrypt(secret, env.FAQ_AI_ENCRYPTION_KEY);
    changed = true;
  }
  return changed;
}

function parseConfigObject(value: unknown, code: string): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    }
    catch {
      throw new Error(`Cannot encrypt secrets in malformed ${code} system config`);
    }
  }
  if (!isPlainObject(value)) throw new Error(`Cannot encrypt secrets in malformed ${code} system config`);
  return value as Record<string, unknown>;
}
