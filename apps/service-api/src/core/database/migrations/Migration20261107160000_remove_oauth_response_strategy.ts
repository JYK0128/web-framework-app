import { Migration } from '@mikro-orm/migrations';

export class Migration20261107160000RemoveOAuthResponseStrategy extends Migration {
  override up(): void {
    this.addSql(`
      update "system_config" as config
      set "value" = (
        select coalesce(jsonb_object_agg(
          provider.key,
          case when jsonb_typeof(provider.value) = 'object' then provider.value - 'responseStrategy' else provider.value end
        ), '{}'::jsonb)::json
        from jsonb_each(config."value"::jsonb) as provider
      )
      where config."code" = 'oauth'
        and jsonb_typeof(config."value"::jsonb) = 'object';
    `);
  }

  override down(): void {
    throw new Error('This migration is irreversible because the obsolete OAuth response strategy was removed.');
  }
}
