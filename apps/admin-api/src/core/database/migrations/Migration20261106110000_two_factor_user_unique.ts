import { Migration } from '@mikro-orm/migrations';

export class Migration20261106110000TwoFactorUserUnique extends Migration {
  override up(): void {
    this.addSql(`do $$ begin
      if exists (
        select 1 from "twoFactor"
        group by "user"
        having count(*) > 1
      ) then
        raise exception 'Cannot add twoFactor_user_unique: duplicate two-factor records exist';
      end if;
    end $$;`);
    this.addSql('alter table "twoFactor" add constraint "twoFactor_user_unique" unique ("user");');
  }

  override down(): void {
    this.addSql('alter table "twoFactor" drop constraint "twoFactor_user_unique";');
  }
}
