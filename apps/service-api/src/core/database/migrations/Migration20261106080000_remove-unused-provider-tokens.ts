import { Migration } from '@mikro-orm/migrations';

export class Migration20261106080000RemoveUnusedProviderTokens extends Migration {
  override up(): void {
    this.addSql('alter table "account" drop column if exists "accessToken", drop column if exists "refreshToken", drop column if exists "accessTokenExpiresAt", drop column if exists "refreshTokenExpiresAt", drop column if exists "scope", drop column if exists "idToken";');
  }

  override down(): void {
    throw new Error('This migration is irreversible because legacy OAuth token data was removed.');
  }
}
