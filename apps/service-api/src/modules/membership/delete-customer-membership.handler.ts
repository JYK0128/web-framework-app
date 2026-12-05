import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { DeleteCustomerMembershipCommand } from '~/modules/membership/delete-customer-membership.command';
import { DeleteCustomerMembershipResponseDto } from '~/modules/membership/delete-customer-membership.response.dto';

@Injectable()
@CommandHandler(DeleteCustomerMembershipCommand)
export class DeleteCustomerMembershipHandler implements ICommandHandler<DeleteCustomerMembershipCommand, DeleteCustomerMembershipResponseDto> {
  private readonly logger = new Logger(DeleteCustomerMembershipHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}
  async execute(command: DeleteCustomerMembershipCommand): Promise<DeleteCustomerMembershipResponseDto> {
    const role = await this.em.transactional(async (em) => {
      const role = await em.findOne(Role, { id: command.membershipId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_MEMBERSHIP_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (role.isSystem) throw new ApplicationError({ code: 'SYSTEM_CUSTOMER_MEMBERSHIP_CANNOT_BE_DELETED', status: HttpStatus.CONFLICT });
      if (await em.count(User, { role: role.id, deletedAt: null }, { filters: false })) throw new ApplicationError({ code: 'CUSTOMER_MEMBERSHIP_IN_USE', status: HttpStatus.CONFLICT });
      role.deletedAt = new Date();
      role.authVersion += 1;
      await em.flush();
      return role;
    });
    try {
      await this.userAuthService.purgeRoleTokenStore(role.id);
    }
    catch (error) {
      this.logger.warn(`Membership deleted but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return DeleteCustomerMembershipResponseDto.parseEntity(role);
  }
}
