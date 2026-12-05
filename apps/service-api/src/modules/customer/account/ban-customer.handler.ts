import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { BanCustomerCommand } from '~/modules/customer/account/ban-customer.command';
import { BanCustomerResponseDto } from '~/modules/customer/account/ban-customer.response.dto';

@Injectable()
@CommandHandler(BanCustomerCommand)
export class BanCustomerHandler implements ICommandHandler<BanCustomerCommand, BanCustomerResponseDto> {
  private readonly logger = new Logger(BanCustomerHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: BanCustomerCommand): Promise<BanCustomerResponseDto> {
    if (command.input.dto.expiresAt && command.input.dto.expiresAt <= new Date()) {
      throw new ApplicationError({ code: 'CUSTOMER_BAN_EXPIRY_MUST_BE_FUTURE', status: HttpStatus.BAD_REQUEST });
    }
    await this.em.transactional(async (em) => {
      const customer = await em.findOne(User, { id: command.input.customerId }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!customer || customer.deletedAt) throw new ApplicationError({ code: 'CUSTOMER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      customer.banned = true;
      customer.banReason = command.input.dto.reason?.trim() || null;
      customer.banExpires = command.input.dto.expiresAt ?? null;
      customer.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(command.input.customerId);
    }
    catch (error) {
      this.logger.warn(`Customer banned but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return BanCustomerResponseDto.ok();
  }
}
