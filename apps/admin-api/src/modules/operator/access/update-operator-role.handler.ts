import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role, RoleCode } from '~/core/database/entities/auth.extensions';
import { assertRoleAssignable } from '~/modules/auth/authorization.helpers';
import { UpdateOperatorRoleCommand } from '~/modules/operator/access/update-operator-role.command';
import { UpdateOperatorRoleResponseDto } from '~/modules/operator/access/update-operator-role.response.dto';
import { assertNotSelf } from '~/modules/operator/operator-actions.helpers';

@Injectable()
@CommandHandler(UpdateOperatorRoleCommand)
export class UpdateOperatorRoleHandler implements ICommandHandler<UpdateOperatorRoleCommand, UpdateOperatorRoleResponseDto> {
  private readonly logger = new Logger(UpdateOperatorRoleHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: UpdateOperatorRoleCommand): Promise<UpdateOperatorRoleResponseDto> {
    assertNotSelf(command.input.operatorId, this.principal);
    const operatorId = command.input.operatorId;
    await this.em.transactional(async (em) => {
      const operator = await em.findOne(User, { id: operatorId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!operator) throw new ApplicationError({ code: 'OPERATOR_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (operator.deletedAt) throw new ApplicationError({ code: 'DELETED_OPERATOR_CANNOT_BE_MODIFIED', status: HttpStatus.CONFLICT });

      const role = await em.findOne(Role, { code: command.input.data.role }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      assertRoleAssignable(role, this.principal.ensureUser());

      const currentRole = operator.role
        ? await em.findOne(Role, { id: operator.role.id }, { filters: false })
        : null;
      if (currentRole?.code === RoleCode.SUPER_ADMIN && role.code !== RoleCode.SUPER_ADMIN) {
        await em.findOneOrFail(Role, { id: currentRole.id }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
        const count = await em.count(User, { role: currentRole.id, deletedAt: null }, { filters: false });
        if (count <= 1) throw new ApplicationError({ code: 'LAST_SUPER_ADMIN_PROTECTED', status: HttpStatus.CONFLICT });
      }
      operator.role = role;
      operator.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(operatorId);
    }
    catch (error) {
      this.logger.warn(`Operator role changed but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return UpdateOperatorRoleResponseDto.ok();
  }
}
