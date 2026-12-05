import { Migration } from '@mikro-orm/migrations';

export class Migration20261107130000WebhookDeliveryOutbox extends Migration {
  override up(): void {
    this.addSql(`create table "webhook_cooldown" (
      "key" varchar(255) not null,
      "expiresAt" timestamptz not null,
      constraint "webhook_cooldown_pkey" primary key ("key")
    );`);
    this.addSql('create index "webhook_cooldown_expiry_index" on "webhook_cooldown" ("expiresAt");');
    this.addSql(`create table "webhook_delivery_outbox" (
      "id" varchar(255) not null,
      "title" varchar(255) not null,
      "text" text not null,
      "cooldownKey" varchar(255) null,
      "alert" jsonb null,
      "attempts" int not null default 0,
      "availableAt" timestamptz not null,
      "createdAt" timestamptz not null,
      "webhookSentAt" timestamptz null,
      "alertPublishedAt" timestamptz null,
      "publishedAt" timestamptz null,
      "failedAt" timestamptz null,
      "lockToken" varchar(255) null,
      "lockedUntil" timestamptz null,
      "lastErrorType" varchar(100) null,
      constraint "webhook_delivery_outbox_pkey" primary key ("id")
    );`);
    this.addSql('create index "webhook_delivery_outbox_pending_index" on "webhook_delivery_outbox" ("publishedAt", "availableAt", "createdAt");');
    this.addSql('create index "webhook_delivery_outbox_pending_cooldown_index" on "webhook_delivery_outbox" ("cooldownKey") where "publishedAt" is null and "failedAt" is null and "cooldownKey" is not null;');
  }

  override down(): void {
    throw new Error('This migration is irreversible because dropping webhook delivery data could discard pending deliveries and cooldowns.');
  }
}
