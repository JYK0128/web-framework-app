import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { UpdateCustomerRoleCommand } from '~/modules/customer/membership/update-customer-role.command';
import { UpdateCustomerRoleResponseDto } from '~/modules/customer/membership/update-customer-role.response.dto';

@Injectable()
@CommandHandler(UpdateCustomerRoleCommand)
export class UpdateCustomerRoleHandler implements ICommandHandler<UpdateCustomerRoleCommand, UpdateCustomerRoleResponseDto> {
  private readonly logger = new Logger(UpdateCustomerRoleHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: UpdateCustomerRoleCommand): Promise<UpdateCustomerRoleResponseDto> {
    const customerId = command.input.customerId;
    await this.em.transactional(async (em) => {
      const customer = await em.findOne(User, { id: customerId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!customer || customer.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      const role = await em.findOne(Role, { code: command.input.dto.role }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_ROLE_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      customer.role = role;
      customer.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(customerId);
    }
    catch (error) {
      this.logger.warn(`Customer role changed but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return UpdateCustomerRoleResponseDto.ok();
  }
}
