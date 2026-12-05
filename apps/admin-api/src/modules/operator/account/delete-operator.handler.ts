import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role, RoleCode } from '~/core/database/entities/auth.extensions';
import { purgePendingAuthChallenges } from '~/modules/auth/account/purge-pending-auth-challenges';
import { DeleteOperatorCommand } from '~/modules/operator/account/delete-operator.command';
import { DeleteOperatorResponseDto } from '~/modules/operator/account/delete-operator.response.dto';
import { assertNotSelf } from '~/modules/operator/operator-actions.helpers';

@Injectable()
@CommandHandler(DeleteOperatorCommand)
export class DeleteOperatorHandler implements ICommandHandler<DeleteOperatorCommand, DeleteOperatorResponseDto> {
  private readonly logger = new Logger(DeleteOperatorHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly kvStore: KvStore, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: DeleteOperatorCommand): Promise<DeleteOperatorResponseDto> {
    assertNotSelf(command.input.operatorId, this.principal);
    const operatorId = command.input.operatorId;
    const emailHash = await this.em.transactional(async (em) => {
      const operator = await em.findOne(User, { id: operatorId }, {
        filters: false,
        populate: ['profile'],
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!operator) throw new ApplicationError({ code: 'OPERATOR_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (operator.deletedAt) throw new ApplicationError({ code: 'DELETED_OPERATOR_CANNOT_BE_MODIFIED', status: HttpStatus.CONFLICT });
      const role = operator.role
        ? await em.findOne(Role, { id: operator.role.id }, { filters: false })
        : null;
      if (role?.code === RoleCode.SUPER_ADMIN) throw new ApplicationError({ code: 'SUPER_ADMIN_PROTECTED', status: HttpStatus.CONFLICT });
      if (!operator.profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });

      operator.deletedAt = new Date();
      operator.authVersion += 1;
      await em.flush();
      return operator.profile.emailHash;
    });
    try {
      await purgePendingAuthChallenges(this.kvStore, operatorId, emailHash);
    }
    catch (error) {
      this.logger.warn(`Operator deleted but pending challenge cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    try {
      await this.userAuthService.purgeUserTokenStore(operatorId);
    }
    catch (error) {
      this.logger.warn(`Operator deleted but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return DeleteOperatorResponseDto.ok();
  }
}
