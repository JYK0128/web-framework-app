import { Migration } from '@mikro-orm/migrations';

export class Migration20261106050000TwoFactorTotpReplay extends Migration {
  override up(): void {
    this.addSql('alter table "twoFactor" add column "lastUsedStep" int null;');
  }

  override down(): void {
    throw new Error('This migration is irreversible because removing lastUsedStep would erase TOTP replay-prevention state.');
  }
}
