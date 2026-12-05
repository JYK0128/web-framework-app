import { raw } from '@mikro-orm/core';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthAccount, AuthReader, AuthUser } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { Account, User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';

@Injectable()
export class OrmAuthReader implements AuthReader {
  constructor(private readonly em: AppEntityManager) {}

  async findUserById(userId: string): Promise<AuthUser | null> {
    const user = await this.em.fork().findOne(User, { id: userId }, { populate: ['role'], filters: false });
    if (!user) return null;
    return {
      id: user.id,
      authVersion: user.authVersion,
      emailVerified: user.emailVerified,
      phoneNumberVerified: user.phoneNumberVerified,
      twoFactorEnabled: user.twoFactorEnabled,
      isDeleted: user.isDeleted,
      isBanned: user.isBanned,
      isLocked: user.isLocked,
      role: user.role && !user.role.deletedAt ? { id: user.role.id, code: user.role.code, permissions: user.role.permissions ?? [], authVersion: user.role.authVersion } : null,
    };
  }

  async findCredentialAccount(userId: string): Promise<AuthAccount | null> {
    const account = await this.em.fork().findOne(Account, { user: userId, providerId: Account.PROVIDER_CREDENTIAL });
    return account;
  }

  async incrementUserAuthVersion(userId: string): Promise<void> {
    const updated = await this.em.fork().nativeUpdate(User, { id: userId }, { authVersion: raw('?? + 1', ['authVersion']) });
    if (updated !== 1) throw new ApplicationError({ code: 'INTERNAL_SERVER_ERROR', status: HttpStatus.INTERNAL_SERVER_ERROR });
  }

  async incrementUserAuthVersionIfCurrent(userId: string, expectedAuthVersion: number): Promise<boolean> {
    return (await this.em.fork().nativeUpdate(User, { id: userId, authVersion: expectedAuthVersion }, { authVersion: raw('?? + 1', ['authVersion']) })) === 1;
  }

  async getRoleAuthVersion(roleId: string): Promise<number | null> {
    const role = await this.em.fork().findOne(Role, { id: roleId }, { filters: false, fields: ['authVersion'] });
    return role?.authVersion ?? null;
  }

  async revokeTokenFamily(familyId: string, expiresAt: Date): Promise<void> {
    const connection = this.em.fork().getConnection();
    await connection.execute(
      'insert into "revoked_auth_family" ("familyId", "expiresAt") values (?, ?) on conflict ("familyId") do update set "expiresAt" = greatest("revoked_auth_family"."expiresAt", excluded."expiresAt")',
      [familyId, expiresAt],
    );
  }

  async isTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const [row] = await this.em.fork().getConnection().execute<{ revoked: boolean }[]>(
      'select exists (select 1 from "revoked_auth_family" where "familyId" = ? and "expiresAt" > now()) as "revoked"',
      [familyId],
    );
    return row?.revoked === true;
  }

  async getRevokedTokenFamilies(familyIds: string[]): Promise<Set<string>> {
    if (familyIds.length === 0) return new Set();
    const placeholders = familyIds.map(() => '?').join(', ');
    const rows = await this.em.fork().getConnection().execute<{ familyId: string }[]>(
      `select "familyId" from "revoked_auth_family" where "expiresAt" > now() and "familyId" in (${placeholders})`,
      familyIds,
    );
    return new Set(rows.map((row) => row.familyId));
  }

  async cleanupExpiredTokenFamilyRevocations(): Promise<void> {
    await this.em.fork().getConnection().execute('delete from "revoked_auth_family" where "expiresAt" <= now()');
  }
}
