import { Migration } from '@mikro-orm/migrations';

export class Migration20261108110000AuthEventOutbox extends Migration {
  override up(): void {
    this.addSql(`create table "auth_event_outbox" (
      "id" varchar(255) not null,
      "eventName" varchar(255) not null,
      "payload" jsonb not null,
      "attempts" int not null default 0,
      "availableAt" timestamptz not null,
      "createdAt" timestamptz not null,
      "publishedAt" timestamptz null,
      "lockToken" varchar(255) null,
      "lockedUntil" timestamptz null,
      "lastErrorType" varchar(100) null,
      constraint "auth_event_outbox_pkey" primary key ("id")
    );`);
    this.addSql('create index "auth_event_outbox_pending_index" on "auth_event_outbox" ("publishedAt", "availableAt", "createdAt");');
  }

  override down(): void {
    throw new Error('This migration is irreversible because dropping the auth event outbox could discard unpublished events.');
  }
}
