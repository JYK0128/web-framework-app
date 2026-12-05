import { Migration } from '@mikro-orm/migrations';

export class Migration20261106030000SupportSchedulerIndexes extends Migration {
  override up(): void {
    this.addSql('create index "support_message_room_created_at_index" on "support_message" ("room_id", "createdAt" desc, "id" desc);');
    this.addSql('create index "support_room_status_last_message_at_index" on "support_room" ("status", "lastMessageAt");');
  }

  override down(): void {
    this.addSql('drop index if exists "support_message_room_created_at_index";');
    this.addSql('drop index if exists "support_room_status_last_message_at_index";');
  }
}
