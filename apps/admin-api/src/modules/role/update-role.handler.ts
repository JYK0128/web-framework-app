import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { assertPermissionsGrantable } from '~/modules/auth/authorization.helpers';
import { UpdateRoleCommand } from '~/modules/role/update-role.command';
import { UpdateRoleResponseDto } from '~/modules/role/update-role.response.dto';

import { normalizePermissions } from './create-role.handler';

@Injectable()
@CommandHandler(UpdateRoleCommand)
export class UpdateRoleHandler implements ICommandHandler<UpdateRoleCommand, UpdateRoleResponseDto> {
  private readonly logger = new Logger(UpdateRoleHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: UpdateRoleCommand): Promise<UpdateRoleResponseDto> {
    const input = command.input.input;
    const permissions = input.permissions === undefined ? undefined : await normalizePermissions(this.em, input.permissions);
    if (permissions) assertPermissionsGrantable(permissions, this.principal.ensureUser());
    const { role, permissionsChanged } = await this.em.transactional(async (em) => {
      const role = await em.findOne(Role, { id: command.input.roleId }, { filters: false, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (role.isSystem) throw new ApplicationError({ code: 'SYSTEM_ROLE_CANNOT_BE_MODIFIED', status: HttpStatus.CONFLICT });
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
        this.logger.warn(`Role permissions updated but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
    }
    return UpdateRoleResponseDto.parseEntity(role, await this.em.count(User, { role: role.id }, { filters: false }));
  }
}
