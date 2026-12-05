import { Migration } from '@mikro-orm/migrations';

export class Migration20261108130000AuthEventOutboxRetryRecovery extends Migration {
  override up(): void {
    this.addSql('alter table "auth_event_outbox" rename column "failedAt" to "lastFailedAt";');
  }

  override down(): void {
    this.addSql('alter table "auth_event_outbox" rename column "lastFailedAt" to "failedAt";');
  }
}
