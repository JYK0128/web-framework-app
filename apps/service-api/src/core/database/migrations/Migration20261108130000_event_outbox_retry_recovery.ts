import { Migration } from '@mikro-orm/migrations';

export class Migration20261108130000EventOutboxRetryRecovery extends Migration {
  override up(): void {
    this.addSql('alter table "event_outbox" rename column "failedAt" to "lastFailedAt";');
  }

  override down(): void {
    this.addSql('alter table "event_outbox" rename column "lastFailedAt" to "failedAt";');
  }
}
