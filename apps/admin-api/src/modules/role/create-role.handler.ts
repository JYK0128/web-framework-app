import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { Permission as PermissionEntity, Role } from '~/core/database/entities/auth.extensions';
import { assertPermissionsGrantable } from '~/modules/auth/authorization.helpers';
import { CreateRoleCommand } from '~/modules/role/create-role.command';
import { CreateRoleResponseDto } from '~/modules/role/create-role.response.dto';

@Injectable()
@CommandHandler(CreateRoleCommand)
export class CreateRoleHandler implements ICommandHandler<CreateRoleCommand, CreateRoleResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext) {}

  async execute(command: CreateRoleCommand): Promise<CreateRoleResponseDto> {
    const input = command.input;
    const code = input.code.trim().toLowerCase();
    try {
      return await this.em.transactional(async (em) => {
        if (await em.findOne(Role, { code }, { filters: false })) {
          throw new ApplicationError({ code: 'ROLE_CODE_ALREADY_EXISTS', status: HttpStatus.CONFLICT });
        }
        const permissions = await normalizePermissions(em, input.permissions);
        assertPermissionsGrantable(permissions, this.principal.ensureUser());
        const role = em.create(Role, {
          code,
          label: input.label.trim(),
          description: input.description?.trim() || null,
          permissions,
          isSystem: false,
        });
        em.persist(role);
        await em.flush();
        return CreateRoleResponseDto.parseEntity(role, 0);
      });
    }
    catch (error) {
      if (error instanceof UniqueConstraintViolationException && error.message.includes('role_code_unique')) {
        throw new ApplicationError({ code: 'ROLE_CODE_ALREADY_EXISTS', status: HttpStatus.CONFLICT });
      }
      throw error;
    }
  }
}

export async function normalizePermissions(em: AppEntityManager, permissions?: string[]): Promise<string[]> {
  const normalized = [...new Set((permissions ?? []).map((permission) => permission.trim().toLowerCase()).filter(Boolean))];
  if (normalized.length === 0) return [];

  const storedPermissions = await em.find(
    PermissionEntity,
    { code: { $in: normalized }, deletedAt: null },
    { filters: false },
  );
  const storedCodes = new Set(storedPermissions.map((permission) => permission.code));
  const invalidPermissions = normalized.filter((permission) => !storedCodes.has(permission));

  if (invalidPermissions.length > 0) {
    throw new ApplicationError({
      code: 'ROLE_PERMISSIONS_INVALID',
      status: HttpStatus.BAD_REQUEST,
      details: { permissions: invalidPermissions },
    });
  }

  return normalized;
}
