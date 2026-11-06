import { Migration } from '@mikro-orm/migrations';
import { OAUTH_PROVIDER_IDS } from '@pkg/server-core/oauth';

export class Migration20261106010000OAuthProviderRegistry extends Migration {
  override up(): void {
    const allowedIds = OAUTH_PROVIDER_IDS.map((id) => `'${id}'`).join(', ');
    this.addSql(`
      update "system_config" as config
      set "value" = coalesce((
        select jsonb_object_agg(entry.key, entry.value)::json
        from jsonb_each(config."value"::jsonb) as entry
        where entry.key in (${allowedIds})
      ), '{}'::json)
      where config."code" = 'oauth'
        and jsonb_typeof(config."value"::jsonb) = 'object';
    `);
  }

  override down(): void {
    this.addSql('-- Removed unsupported OAuth provider configuration cannot be restored.');
  }
}
