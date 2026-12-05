import { Migration } from '@mikro-orm/migrations';

export class Migration20261106040000AccountProviderUniqueness extends Migration {
  override up(): void {
    this.addSql(`do $$ begin
      if exists (
        select 1 from "account"
        group by "providerId", "accountId"
        having count(*) > 1
      ) then
        raise exception 'Cannot add account_provider_account_unique: duplicate provider/account identities exist';
      end if;
    end $$;`);
    this.addSql('alter table "account" add constraint "account_provider_account_unique" unique ("providerId", "accountId");');
  }

  override down(): void {
    this.addSql('alter table "account" drop constraint "account_provider_account_unique";');
  }
}
