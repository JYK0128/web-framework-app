import { Migration } from '@mikro-orm/migrations';

export class Migration20261108120000AuthEventOutboxFailureState extends Migration {
  override up(): void {
    this.addSql('alter table "auth_event_outbox" add column "failedAt" timestamptz null;');
  }

  override down(): void {
    this.addSql('alter table "auth_event_outbox" drop column "failedAt";');
  }
}
