import { randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError } from '@pkg/shared/common';
import { encrypt, hashWithSecret } from '@pkg/shared/server';

import { Account, Profile, User } from '~/core/database/entities/auth';
import { TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { purgePendingAuthChallenges } from '~/modules/auth/account/purge-pending-auth-challenges';
import { authEmailIdentityLockKey } from '~/modules/auth/auth.key';
import { DeleteCustomerCommand } from '~/modules/customer/account/delete-customer.command';
import { DeleteCustomerResponseDto } from '~/modules/customer/account/delete-customer.response.dto';

@Injectable()
@CommandHandler(DeleteCustomerCommand)
export class DeleteCustomerHandler implements ICommandHandler<DeleteCustomerCommand, DeleteCustomerResponseDto> {
  private readonly logger = new Logger(DeleteCustomerHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly kvStore: KvStore, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: DeleteCustomerCommand): Promise<DeleteCustomerResponseDto> {
    let emailHash = '';
    await this.em.transactional(async (em) => {
      const identity = await em.findOne(Profile, { user: command.customerId }, { filters: false });
      if (!identity) throw new ApplicationError({ code: 'CUSTOMER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      emailHash = identity.emailHash;
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [authEmailIdentityLockKey(identity.emailHash)], 'run');

      const customer = await em.findOne(User, { id: command.customerId }, { filters: false, populate: ['profile'], refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!customer || customer.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      const profile = customer.profile;
      if (!profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });

      customer.deletedAt = new Date();
      customer.authVersion += 1;
      customer.emailVerified = false;
      customer.phoneNumberVerified = false;
      customer.twoFactorEnabled = false;
      customer.metadata = { deletionReason: 'admin-delete' };
      profile.name = '삭제된 사용자';
      profile.emailEncrypted = encrypt(randomUUID(), env.PII_ENCRYPTION_KEY);
      profile.emailHash = hashWithSecret(randomUUID(), env.PII_HASH_KEY);
      profile.image = null;
      profile.phoneNumberEncrypted = null;
      profile.phoneNumberHash = null;
      profile.ciHash = null;
      profile.diHash = null;

      await em.nativeDelete(Account, { user: command.customerId });
      await em.nativeDelete(TwoFactor, { user: command.customerId });
      await em.flush();
    });
    try {
      await purgePendingAuthChallenges(this.kvStore, command.customerId, emailHash);
    }
    catch (error) {
      this.logger.warn(`Customer deleted but pending challenge cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    try {
      await this.userAuthService.purgeUserTokenStore(command.customerId);
    }
    catch (error) {
      this.logger.warn(`Customer deleted but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return DeleteCustomerResponseDto.ok();
  }
}
