import { Migration } from '@mikro-orm/migrations';

// eslint-disable-next-line sonarjs/class-name -- MikroORM derives migration names from this class.
export class Migration20261107140000_faq_chat_model_default extends Migration {
  override up(): void {
    this.addSql(`update "system_config" set "value" = jsonb_set("value", '{chatModel}', '"gemini-3.5-flash-lite"'::jsonb), "updatedAt" = now() where "code" = 'faqAi' and "value" ->> 'chatModel' = 'gemini-3.1-flash-lite';`);
  }

  override down(): void {
    throw new Error('This migration is irreversible because the original FAQ chat model cannot be distinguished from later operator changes.');
  }
}
