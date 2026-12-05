import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { UnbanCustomerCommand } from '~/modules/customer/account/unban-customer.command';
import { UnbanCustomerResponseDto } from '~/modules/customer/account/unban-customer.response.dto';

@Injectable()
@CommandHandler(UnbanCustomerCommand)
export class UnbanCustomerHandler implements ICommandHandler<UnbanCustomerCommand, UnbanCustomerResponseDto> {
  private readonly logger = new Logger(UnbanCustomerHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: UnbanCustomerCommand): Promise<UnbanCustomerResponseDto> {
    await this.em.transactional(async (em) => {
      const customer = await em.findOne(User, { id: command.customerId }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!customer || customer.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      customer.banned = false;
      customer.banReason = null;
      customer.banExpires = null;
      customer.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(command.customerId);
    }
    catch (error) {
      this.logger.warn(`Customer unbanned but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return UnbanCustomerResponseDto.ok();
  }
}
