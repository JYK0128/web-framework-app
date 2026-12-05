import { Migration } from '@mikro-orm/migrations';

// eslint-disable-next-line sonarjs/class-name -- MikroORM derives migration names from this class.
export class Migration20261106060000_faq_embedding_retry_state extends Migration {
  override up(): void {
    this.addSql('create table "faq_embedding_retry" ("faqId" varchar(255) not null, "contentHash" varchar(32) not null, "model" text not null, "attempts" smallint not null default 1, "retryAt" timestamptz not null, "updatedAt" timestamptz not null default now(), constraint "faq_embedding_retry_pkey" primary key ("faqId"), constraint "faq_embedding_retry_faq_fk" foreign key ("faqId") references "faq" ("id") on update cascade on delete cascade);');
  }

  override down(): void {
    throw new Error('This migration is irreversible because dropping FAQ embedding retry state would discard failure and backoff history.');
  }
}
