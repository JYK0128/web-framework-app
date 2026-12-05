import { Migration } from '@mikro-orm/migrations';

export class Migration20261106020000RemoveLegacyAuthTables extends Migration {
  override up(): void {
    this.addSql('drop table if exists "refresh_token";');
    this.addSql('drop table if exists "session";');
  }

  override down(): void {
    throw new Error('This migration is irreversible because legacy authentication tables were removed.');
  }
}
