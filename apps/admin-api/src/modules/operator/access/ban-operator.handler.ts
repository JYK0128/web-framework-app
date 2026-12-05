import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role, RoleCode } from '~/core/database/entities/auth.extensions';
import { BanOperatorCommand } from '~/modules/operator/access/ban-operator.command';
import { BanOperatorResponseDto } from '~/modules/operator/access/ban-operator.response.dto';
import { assertNotSelf } from '~/modules/operator/operator-actions.helpers';

@Injectable()
@CommandHandler(BanOperatorCommand)
export class BanOperatorHandler implements ICommandHandler<BanOperatorCommand, BanOperatorResponseDto> {
  private readonly logger = new Logger(BanOperatorHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: BanOperatorCommand): Promise<BanOperatorResponseDto> {
    assertNotSelf(command.input.operatorId, this.principal);
    if (command.input.data.expiresAt && command.input.data.expiresAt <= new Date()) {
      throw new ApplicationError({ code: 'BAN_EXPIRY_MUST_BE_FUTURE', status: HttpStatus.BAD_REQUEST });
    }
    const operatorId = command.input.operatorId;
    await this.em.transactional(async (em) => {
      const operator = await em.findOne(User, { id: operatorId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!operator) throw new ApplicationError({ code: 'OPERATOR_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (operator.deletedAt) throw new ApplicationError({ code: 'DELETED_OPERATOR_CANNOT_BE_MODIFIED', status: HttpStatus.CONFLICT });
      const role = operator.role
        ? await em.findOne(Role, { id: operator.role.id }, { filters: false })
        : null;
      if (role?.code === RoleCode.SUPER_ADMIN) throw new ApplicationError({ code: 'SUPER_ADMIN_PROTECTED', status: HttpStatus.CONFLICT });

      operator.banned = true;
      operator.banReason = command.input.data.reason?.trim() || null;
      operator.banExpires = command.input.data.expiresAt ?? null;
      operator.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(operatorId);
    }
    catch (error) {
      this.logger.warn(`Operator banned but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return BanOperatorResponseDto.ok();
  }
}
