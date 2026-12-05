import { Migration } from '@mikro-orm/migrations';

const ALLOWED_PROVIDER_IDS = [
  'google',
  'kakao',
  'naver',
  'github',
  'apple',
  'microsoft',
  'discord',
  'line',
  'facebook',
  'instagram',
  'x',
] as const;

export class Migration20261106010000OAuthProviderRegistry extends Migration {
  override up(): void {
    const allowedIds = ALLOWED_PROVIDER_IDS.map((id) => `'${id}'`).join(', ');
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
    throw new Error('This migration is irreversible because removed OAuth provider configurations cannot be restored.');
  }
}
