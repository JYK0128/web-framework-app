import { Migration } from '@mikro-orm/migrations';

export class Migration20261106000000_faq_embeddings extends Migration {
  override up(): void {
    this.addSql('alter table "system_config" drop constraint "system_config_code_check";');
    this.addSql('alter table "system_config" add constraint "system_config_code_check" check ("code" in (\'operation\', \'maintenance\', \'inquiry\', \'webhook\', \'notification\', \'oauth\', \'faqAi\'));');
    this.addSql(`insert into "system_config" ("id", "createdAt", "updatedAt", "code", "value", "description") values ('faq-ai-provider-config', now(), now(), 'faqAi', '{"chatProvider":"google","chatModel":"gemini-3.1-flash-lite","embeddingProvider":"google","embeddingModel":"gemini-embedding-001","googleApiKey":"","openaiApiKey":"","anthropicApiKey":""}', 'FAQ 챗봇 AI 제공자와 모델 설정') on conflict ("code") do nothing;`);
    this.addSql('create extension if not exists vector;');
    this.addSql('create table "faq_embedding" ("faqId" varchar(255) not null, "contentHash" varchar(32) not null, "model" varchar(100) not null, "embedding" vector(1536) not null, "updatedAt" timestamptz not null default now(), constraint "faq_embedding_pkey" primary key ("faqId"), constraint "faq_embedding_faq_fk" foreign key ("faqId") references "faq" ("id") on update cascade on delete cascade);');
  }

  override down(): void {
    this.addSql('drop table "faq_embedding";');
    this.addSql('delete from "system_config" where "code" = \'faqAi\';');
    this.addSql('alter table "system_config" drop constraint "system_config_code_check";');
    this.addSql('alter table "system_config" add constraint "system_config_code_check" check ("code" in (\'operation\', \'maintenance\', \'inquiry\', \'webhook\', \'notification\', \'oauth\'));');
  }
}
