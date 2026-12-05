import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { UnbanOperatorCommand } from '~/modules/operator/access/unban-operator.command';
import { UnbanOperatorResponseDto } from '~/modules/operator/access/unban-operator.response.dto';

@Injectable()
@CommandHandler(UnbanOperatorCommand)
export class UnbanOperatorHandler implements ICommandHandler<UnbanOperatorCommand, UnbanOperatorResponseDto> {
  private readonly logger = new Logger(UnbanOperatorHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: UnbanOperatorCommand): Promise<UnbanOperatorResponseDto> {
    const operatorId = command.input.operatorId;
    await this.em.transactional(async (em) => {
      const operator = await em.findOne(User, { id: operatorId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!operator) throw new ApplicationError({ code: 'OPERATOR_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (operator.deletedAt) throw new ApplicationError({ code: 'DELETED_OPERATOR_CANNOT_BE_MODIFIED', status: HttpStatus.CONFLICT });
      operator.banned = false;
      operator.banReason = null;
      operator.banExpires = null;
      operator.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(operatorId);
    }
    catch (error) {
      this.logger.warn(`Operator unbanned but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return UnbanOperatorResponseDto.ok();
  }
}
