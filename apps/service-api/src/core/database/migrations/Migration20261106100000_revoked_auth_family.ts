import { Migration } from '@mikro-orm/migrations';

export class Migration20261106100000RevokedAuthFamily extends Migration {
  override up(): void {
    this.addSql('create table "revoked_auth_family" ("familyId" uuid primary key, "expiresAt" timestamptz not null);');
    this.addSql('create index "revoked_auth_family_expires_at_idx" on "revoked_auth_family" ("expiresAt");');
  }

  override down(): void {
    throw new Error('This migration is irreversible because dropping revoked auth families would erase token-revocation state.');
  }
}
