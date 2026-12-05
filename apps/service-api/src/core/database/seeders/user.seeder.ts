import type { EntityManager } from '@mikro-orm/core';
import { Seeder } from '@mikro-orm/seeder';
import { ALL_SERVICE_PERMISSIONS, MEMBER_PERMISSION_CODES } from '@pkg/shared';
import { createLogger } from '@pkg/shared/common';
import { encrypt, hashPassword, hashWithSecret } from '@pkg/shared/server';

import { Account, Profile, User } from '~/core/database/entities/auth';
import { Role, RoleCode } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';

const SUPER_USER_INIT_EMAIL = 'user@test.com';
// eslint-disable-next-line sonarjs/no-hardcoded-passwords -- local development seed account only
const SUPER_USER_INIT_PASSWORD = '1q2w3e4r1@';
const logger = createLogger('service-api.seeder');

export class UserSeeder extends Seeder {
  async run(em: EntityManager): Promise<void> {
    let superUserRole = await em.findOne(Role, { code: RoleCode.SUPER_USER }, { filters: false });
    if (!superUserRole) {
      superUserRole = em.create(Role, {
        code: RoleCode.SUPER_USER,
        label: '슈퍼 유저',
        description: '기능 테스트 및 데모/홍보용 슈퍼 유저',
        isSystem: true,
        permissions: ALL_SERVICE_PERMISSIONS.map((permission) => permission.code),
      });
      em.persist(superUserRole);
    }
    else {
      const permissions = ALL_SERVICE_PERMISSIONS.map((permission) => permission.code);
      if (hasDifferentPermissions(superUserRole.permissions, permissions)) superUserRole.authVersion += 1;
      superUserRole.permissions = permissions;
    }

    await em.flush();

    let memberRole = await em.findOne(Role, { code: RoleCode.MEMBER }, { filters: false });
    if (!memberRole) {
      memberRole = em.create(Role, {
        code: RoleCode.MEMBER,
        label: '회원',
        description: '기본 서비스 이용 회원',
        isSystem: true,
        permissions: MEMBER_PERMISSION_CODES,
      });
      em.persist(memberRole);
    }
    else {
      if (hasDifferentPermissions(memberRole.permissions, MEMBER_PERMISSION_CODES)) memberRole.authVersion += 1;
      memberRole.permissions = MEMBER_PERMISSION_CODES;
    }

    await em.flush();

    const existingUserCount = await em.count(User, {
      role: superUserRole,
    }, { filters: false });

    if (existingUserCount > 0 || (env.NODE_ENV === 'production' && !env.DEMO_ENABLED)) {
      return;
    }

    const initialEmail = SUPER_USER_INIT_EMAIL;
    const initialPassword = SUPER_USER_INIT_PASSWORD;
    const protectedEmail = {
      encrypted: encrypt(initialEmail, env.PII_ENCRYPTION_KEY),
      hash: hashWithSecret(initialEmail, env.PII_HASH_KEY),
    };

    const user = em.create(User, {
      emailVerified: true,
      role: superUserRole,
    });
    const profile = em.create(Profile, {
      user,
      emailEncrypted: protectedEmail.encrypted,
      emailHash: protectedEmail.hash,
      name: 'Super User',
    });

    const hashedPassword = await hashPassword(initialPassword);

    const account = em.create(Account, {
      user,
      accountId: user.id,
      providerId: Account.PROVIDER_CREDENTIAL,
      password: hashedPassword,
    });

    em.persist([user, profile, account]);
    await em.flush();

    logger.info('Seeded initial Super User', { event: 'database.seed', accountType: 'super-user' });
  }
}

function hasDifferentPermissions(current: string[], next: string[]): boolean {
  const currentSet = new Set(current);
  return currentSet.size !== next.length || next.some((permission) => !currentSet.has(permission));
}
