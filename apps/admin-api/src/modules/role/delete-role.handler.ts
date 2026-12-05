import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { DeleteRoleCommand } from '~/modules/role/delete-role.command';
import { DeleteRoleResponseDto } from '~/modules/role/delete-role.response.dto';

@Injectable()
@CommandHandler(DeleteRoleCommand)
export class DeleteRoleHandler implements ICommandHandler<DeleteRoleCommand, DeleteRoleResponseDto> {
  private readonly logger = new Logger(DeleteRoleHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: DeleteRoleCommand): Promise<DeleteRoleResponseDto> {
    const role = await this.em.transactional(async (em) => {
      const role = await em.findOne(Role, { id: command.input.roleId }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (role.isSystem) throw new ApplicationError({ code: 'SYSTEM_ROLE_CANNOT_BE_DELETED', status: HttpStatus.CONFLICT });
      // Deleted operators can be restored, so their role reference still keeps this role in use.
      if (await em.count(User, { role: role.id }, { filters: false })) {
        throw new ApplicationError({ code: 'ROLE_IN_USE', status: HttpStatus.CONFLICT });
      }
      role.deletedAt = new Date();
      role.authVersion += 1;
      await em.flush();
      return role;
    });
    try {
      await this.userAuthService.purgeRoleTokenStore(role.id);
    }
    catch (error) {
      this.logger.warn(`Role deleted but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return DeleteRoleResponseDto.parseEntity(role);
  }
}
