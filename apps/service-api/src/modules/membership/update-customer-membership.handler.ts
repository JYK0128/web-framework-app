import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { normalizePermissions } from '~/modules/membership/customer-membership.helpers';
import { UpdateCustomerMembershipCommand } from '~/modules/membership/update-customer-membership.command';
import { UpdateCustomerMembershipResponseDto } from '~/modules/membership/update-customer-membership.response.dto';

@Injectable()
@CommandHandler(UpdateCustomerMembershipCommand)
export class UpdateCustomerMembershipHandler implements ICommandHandler<UpdateCustomerMembershipCommand, UpdateCustomerMembershipResponseDto> {
  private readonly logger = new Logger(UpdateCustomerMembershipHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}
  async execute(command: UpdateCustomerMembershipCommand): Promise<UpdateCustomerMembershipResponseDto> {
    const input = command.input.dto;
    const permissions = input.permissions === undefined ? undefined : await normalizePermissions(this.em, input.permissions);
    const { role, permissionsChanged } = await this.em.transactional(async (em) => {
      const role = await em.findOne(Role, { id: command.input.membershipId }, { filters: false, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_MEMBERSHIP_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (input.label !== undefined) role.label = input.label.trim();
      if (input.description !== undefined) role.description = input.description.trim() || null;
      role.updatedAt = new Date();
      const permissionsChanged = permissions !== undefined
        && (new Set(role.permissions).size !== permissions.length || permissions.some((permission) => !role.permissions.includes(permission)));
      if (permissions !== undefined) role.permissions = permissions;
      if (permissionsChanged) role.authVersion += 1;
      await em.flush();
      return { role, permissionsChanged };
    });
    if (permissionsChanged) {
      try {
        // The committed role authVersion invalidates existing JWTs; this only removes stale Redis entries.
        await this.userAuthService.purgeRoleTokenStore(role.id);
      }
      catch (error) {
        this.logger.warn(`Membership permissions updated but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
    }
    return UpdateCustomerMembershipResponseDto.parseEntity(role, await this.em.count(User, { role: role.id, deletedAt: null }, { filters: false }));
  }
}
