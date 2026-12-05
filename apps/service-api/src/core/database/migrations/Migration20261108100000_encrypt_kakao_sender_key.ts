import { Migration } from '@mikro-orm/migrations';
import { decrypt, encrypt, isEncrypted } from '@pkg/shared/server';

import { env } from '~/env';

type SystemConfigRow = { value: unknown };

export class Migration20261108100000EncryptKakaoSenderKey extends Migration {
  override async up(): Promise<void> {
    const [row] = await this.execute('select "value" from "system_config" where "code" = ?', ['notification']) as SystemConfigRow[];
    if (!row) return;

    let value = row.value;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      }
      catch {
        throw new Error('Cannot encrypt malformed notification configuration');
      }
    }
    if (!isRecord(value)) throw new Error('Cannot encrypt malformed notification configuration');

    const messenger = value.messenger;
    if (!isRecord(messenger)) return;
    const kakao = messenger.kakao;
    if (!isRecord(kakao)) return;
    const senderKey = kakao.senderKey;
    if (typeof senderKey !== 'string' || senderKey.length === 0) return;
    if (isEncrypted(senderKey)) {
      decrypt(senderKey, env.NOTIFICATION_MESSENGER_ENCRYPTION_KEY);
      return;
    }

    kakao.senderKey = encrypt(senderKey, env.NOTIFICATION_MESSENGER_ENCRYPTION_KEY);
    await this.execute('update "system_config" set "value" = ?::jsonb, "updatedAt" = now() where "code" = ?', [JSON.stringify(value), 'notification']);
  }

  override async down(): Promise<void> {
    throw new Error('This migration is irreversible because the encrypted Kakao sender key cannot be restored to plaintext.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
