import { Migration } from '@mikro-orm/migrations';

export class Migration20261108120000EventOutboxFailureState extends Migration {
  override up(): void {
    this.addSql('alter table "event_outbox" add column "failedAt" timestamptz null;');
  }

  override down(): void {
    this.addSql('alter table "event_outbox" drop column "failedAt";');
  }
}
