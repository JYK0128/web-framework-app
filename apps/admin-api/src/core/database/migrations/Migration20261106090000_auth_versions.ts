import { Migration } from '@mikro-orm/migrations';

export class Migration20261106090000AuthVersions extends Migration {
  override up(): void {
    this.addSql('alter table "user" add column "authVersion" integer not null default 0;');
    this.addSql('alter table "role" add column "authVersion" integer not null default 0;');
  }

  override down(): void {
    throw new Error('This migration is irreversible because dropping authVersion would erase account and role token-invalidation state.');
  }
}
