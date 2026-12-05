import { Migration } from '@mikro-orm/migrations';
import { decrypt, encrypt, isEncrypted } from '@pkg/shared/server';

import { env } from '~/env';

type TwoFactorSecretRow = { id: string, secret: string };

export class Migration20261106120000EncryptTwoFactorSecrets extends Migration {
  override async up(): Promise<void> {
    const rows = await this.execute('select "id", "secret" from "twoFactor"') as TwoFactorSecretRow[];
    const encryptionKey = env.TWO_FACTOR_ENCRYPTION_KEY;
    for (const row of rows) {
      if (isEncrypted(row.secret)) {
        // Validate the key and authentication tag before treating a value as already migrated.
        decrypt(row.secret, encryptionKey);
        continue;
      }
      await this.execute(
        'update "twoFactor" set "secret" = ?, "updatedAt" = now() where "id" = ?',
        [encrypt(row.secret, encryptionKey), row.id],
      );
    }
  }

  override async down(): Promise<void> {
    throw new Error('This migration is irreversible because encrypted TOTP secrets cannot be restored to plaintext.');
  }
}
