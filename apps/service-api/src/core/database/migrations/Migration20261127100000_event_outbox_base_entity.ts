import { Migration } from '@mikro-orm/migrations';

export class Migration20261127100000EventOutboxBaseEntity extends Migration {
  override up(): void {
    this.addSql('alter table "event_outbox" add column "createdBy" varchar(255) null;');
    this.addSql('alter table "event_outbox" add column "updatedAt" timestamptz null;');
    this.addSql('update "event_outbox" set "updatedAt" = "createdAt" where "updatedAt" is null;');
    this.addSql('alter table "event_outbox" alter column "updatedAt" set not null;');
    this.addSql('alter table "event_outbox" add column "updatedBy" varchar(255) null;');
    this.addSql('alter table "event_outbox" add column "deletedAt" timestamptz null;');
    this.addSql('alter table "event_outbox" add column "deletedBy" varchar(255) null;');
    this.addSql('alter table "event_outbox" add column "metadata" jsonb null;');
  }

  override down(): void {
    this.addSql('alter table "event_outbox" drop column "metadata", drop column "deletedBy", drop column "deletedAt", drop column "updatedBy", drop column "updatedAt", drop column "createdBy";');
  }
}
