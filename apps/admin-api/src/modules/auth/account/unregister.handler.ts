import { randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError } from '@pkg/shared/common';
import { encrypt, hashWithSecret } from '@pkg/shared/server';

import { Account, Profile, User } from '~/core/database/entities/auth';
import { RoleCode, TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { purgePendingAuthChallenges } from '~/modules/auth/account/purge-pending-auth-challenges';
import { UnregisterCommand } from '~/modules/auth/account/unregister.command';
import { UnregisterResponseDto } from '~/modules/auth/account/unregister.response.dto';
import { authEmailIdentityLockKey } from '~/modules/auth/auth.key';

@Injectable()
@CommandHandler(UnregisterCommand)
export class UnregisterHandler implements ICommandHandler<UnregisterCommand, UnregisterResponseDto> {
  private readonly logger = new Logger(UnregisterHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly kvStore: KvStore, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(): Promise<UnregisterResponseDto> {
    const principal = this.principal.ensureUser();
    const userId = principal.id;
    let emailHash = '';
    await this.em.transactional(async (em) => {
      const identity = await em.findOne(Profile, { user: userId }, { filters: false });
      if (!identity) throw new ApplicationError({ code: 'USER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      emailHash = identity.emailHash;
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [authEmailIdentityLockKey(identity.emailHash)], 'run');

      const user = await em.findOne(User, { id: userId }, { filters: false, populate: ['profile', 'role'], refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!user || user.deletedAt) throw new ApplicationError({ code: 'USER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (user.isBanned || user.isLocked || user.authVersion !== principal.authVersion) {
        throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
      }
      if (user.role?.code === RoleCode.SUPER_ADMIN) throw new ApplicationError({ code: 'SUPER_ADMIN_PROTECTED', status: HttpStatus.CONFLICT });
      const profile = user.profile;
      if (!profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });

      const deletedAt = new Date();
      user.deletedAt = deletedAt;
      user.authVersion += 1;
      user.emailVerified = false;
      user.phoneNumberVerified = false;
      user.twoFactorEnabled = false;
      user.metadata = { deletionReason: 'self-unregister' };
      profile.name = '탈퇴한 사용자';
      profile.emailEncrypted = encrypt(randomUUID(), env.PII_ENCRYPTION_KEY);
      profile.emailHash = hashWithSecret(randomUUID(), env.PII_HASH_KEY);
      profile.image = null;
      profile.phoneNumberEncrypted = null;
      profile.phoneNumberHash = null;
      profile.ciHash = null;
      profile.diHash = null;

      await em.nativeDelete(Account, { user: userId });
      await em.nativeDelete(TwoFactor, { user: userId });
      await em.flush();
    });
    try {
      await purgePendingAuthChallenges(this.kvStore, userId, emailHash);
    }
    catch (error) {
      this.logger.warn(`User unregistered but pending challenge cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    try {
      await this.userAuthService.purgeUserTokenStore(userId);
    }
    catch (error) {
      this.logger.warn(`User unregistered but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return UnregisterResponseDto.ok();
  }
}
