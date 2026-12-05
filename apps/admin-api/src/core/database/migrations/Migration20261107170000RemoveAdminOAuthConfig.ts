import { Migration } from '@mikro-orm/migrations';

export class Migration20261107170000RemoveAdminOAuthConfig extends Migration {
  override up(): void {
    this.addSql(`delete from "system_config" where "code" = 'oauth';`);
    this.addSql('alter table "system_config" drop constraint "system_config_code_check";');
    this.addSql(`alter table "system_config" add constraint "system_config_code_check" check ("code" in ('email', 'webhook'));`);
  }

  override down(): void {
    throw new Error('This migration is irreversible because the admin OAuth configuration was removed.');
  }
}
