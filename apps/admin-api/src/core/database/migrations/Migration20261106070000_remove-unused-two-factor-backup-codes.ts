import { Migration } from '@mikro-orm/migrations';

export class Migration20261106070000RemoveUnusedTwoFactorBackupCodes extends Migration {
  override up(): void {
    this.addSql('alter table "twoFactor" drop column if exists "backupCodes";');
  }

  override down(): void {
    throw new Error('This migration is irreversible because two-factor backup-code data was removed.');
  }
}
