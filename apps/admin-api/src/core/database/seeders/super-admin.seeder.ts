import type { EntityManager } from '@mikro-orm/core';
import { Seeder } from '@mikro-orm/seeder';
import { AdminPermission, ALL_ADMIN_PERMISSIONS } from '@pkg/shared';
import { createLogger } from '@pkg/shared/common';
import { assertPasswordPolicy } from '@pkg/shared/policy';
import { encrypt, hashPassword, hashWithSecret } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, Profile, User } from '~/core/database/entities/auth';
import { Role, RoleCode } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';

const ADMIN_INIT_EMAIL = 'admin@test.com';
// eslint-disable-next-line sonarjs/no-hardcoded-passwords -- local development seed account only
const ADMIN_INIT_PASSWORD = '1q2w3e4r1@';
const logger = createLogger('admin-api.seeder');

export class SuperAdminSeeder extends Seeder {
  async run(em: EntityManager): Promise<void> {
    const allPermissionCodes = ALL_ADMIN_PERMISSIONS.map(({ code }) => code);
    let superAdminRole = await em.findOne(Role, { code: RoleCode.SUPER_ADMIN }, { filters: false });
    if (!superAdminRole) {
      superAdminRole = em.create(Role, {
        code: RoleCode.SUPER_ADMIN,
        label: '최고 운영자',
        description: '시스템 전체 권한을 보유한 최고 운영자',
        isSystem: true,
        permissions: allPermissionCodes,
      });
      em.persist(superAdminRole);
    }
    else {
      const permissionsChanged = hasDifferentPermissions(superAdminRole.permissions, allPermissionCodes);
      if (permissionsChanged || superAdminRole.deletedAt) superAdminRole.authVersion += 1;
      superAdminRole.permissions = allPermissionCodes;
      superAdminRole.deletedAt = null;
      superAdminRole.deletedBy = null;
    }

    let adminRole = await em.findOne(Role, { code: RoleCode.ADMIN }, { filters: false });
    if (!adminRole) {
      adminRole = em.create(Role, {
        code: RoleCode.ADMIN,
        label: '운영자',
        description: '운영자 계정 조회 권한을 보유한 운영 역할',
        isSystem: true,
        permissions: [AdminPermission.operator.read.code, AdminPermission.qna.read.code, AdminPermission.qna.update.code, AdminPermission.qna.delete.code, AdminPermission.support.read.code, AdminPermission.support.update.code],
      });
      em.persist(adminRole);
    }
    else {
      const permissions = [AdminPermission.operator.read.code, AdminPermission.qna.read.code, AdminPermission.qna.update.code, AdminPermission.qna.delete.code, AdminPermission.support.read.code, AdminPermission.support.update.code];
      const permissionsChanged = hasDifferentPermissions(adminRole.permissions, permissions);
      if (permissionsChanged || adminRole.deletedAt) adminRole.authVersion += 1;
      adminRole.permissions = permissions;
      adminRole.deletedAt = null;
      adminRole.deletedBy = null;
    }

    await em.flush();

    const existingSuperAdminCount = await em.count(User, { role: superAdminRole }, { filters: false });
    if (existingSuperAdminCount > 0) return;

    const { email: initialEmail, password: initialPassword } = getInitialAdminCredentials();
    const email = {
      encrypted: encrypt(initialEmail, env.PII_ENCRYPTION_KEY),
      hash: hashWithSecret(initialEmail, env.PII_HASH_KEY),
    };
    const existingSuperAdmin = await em.findOne(User, { profile: { emailHash: email.hash } }, { filters: false });

    if (existingSuperAdmin) {
      throw new Error('INITIAL_ADMIN_EMAIL is already assigned to another account');
    }

    const user = em.create(User, {
      emailVerified: true,
      role: superAdminRole,
    });
    const profile = em.create(Profile, {
      user,
      emailEncrypted: email.encrypted,
      emailHash: email.hash,
      name: 'Super Admin',
    });

    const hashedPassword = await hashPassword(initialPassword);

    const account = em.create(Account, {
      user,
      accountId: user.id,
      providerId: Account.PROVIDER_CREDENTIAL,
      password: hashedPassword,
      metadata: { passwordUpdatedAt: new Date() },
    });

    em.persist([user, profile, account]);
    await em.flush();

    logger.info('Seeded initial SuperAdmin', { event: 'database.seed', accountType: 'super-admin' });
  }
}

function getInitialAdminCredentials(): { email: string, password: string } {
  if (env.NODE_ENV !== 'production' || env.DEMO_ENABLED) {
    return { email: ADMIN_INIT_EMAIL, password: ADMIN_INIT_PASSWORD };
  }
  const { INITIAL_ADMIN_EMAIL: email, INITIAL_ADMIN_PASSWORD: password } = env;
  if (!email || !password) {
    throw new Error('INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD are required to bootstrap a production admin account');
  }
  assertPasswordPolicy(password, SECURITY_CONFIG.password);
  return { email, password };
}

function hasDifferentPermissions(current: string[], next: string[]): boolean {
  const currentSet = new Set(current);
  return currentSet.size !== next.length || next.some((permission) => !currentSet.has(permission));
}
