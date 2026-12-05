import { Migration } from '@mikro-orm/migrations';

// eslint-disable-next-line sonarjs/class-name -- MikroORM derives migration names from this class.
export class Migration20261106010001_faq_embedding_model_text extends Migration {
  override up(): void {
    this.addSql('alter table "faq_embedding" alter column "model" type text;');
  }

  override down(): void {
    this.addSql('alter table "faq_embedding" alter column "model" type varchar(100);');
  }
}
