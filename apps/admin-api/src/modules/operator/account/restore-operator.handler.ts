import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { RestoreOperatorCommand } from '~/modules/operator/account/restore-operator.command';
import { RestoreOperatorResponseDto } from '~/modules/operator/account/restore-operator.response.dto';

@Injectable()
@CommandHandler(RestoreOperatorCommand)
export class RestoreOperatorHandler implements ICommandHandler<RestoreOperatorCommand, RestoreOperatorResponseDto> {
  private readonly logger = new Logger(RestoreOperatorHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: RestoreOperatorCommand): Promise<RestoreOperatorResponseDto> {
    const operatorId = command.input.operatorId;
    await this.em.transactional(async (em) => {
      const operator = await em.findOne(User, { id: operatorId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!operator) throw new ApplicationError({ code: 'OPERATOR_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (!operator.deletedAt) throw new ApplicationError({ code: 'OPERATOR_NOT_DELETED', status: HttpStatus.CONFLICT });
      if (operator.metadata?.deletionReason === 'self-unregister') throw new ApplicationError({ code: 'UNREGISTERED_OPERATOR_CANNOT_BE_RESTORED', status: HttpStatus.CONFLICT });
      const role = operator.role
        ? await em.findOne(Role, { id: operator.role.id }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE })
        : null;
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      operator.deletedAt = null;
      operator.deletedBy = null;
      operator.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(operatorId);
    }
    catch (error) {
      this.logger.warn(`Operator restored but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return RestoreOperatorResponseDto.ok();
  }
}
