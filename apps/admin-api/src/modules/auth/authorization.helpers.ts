import { HttpStatus } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';

import { RoleCode } from '~/core/database/entities/auth.extensions';

type UserPrincipal = { roles: string[], permissions: string[] };

export function assertPermissionsGrantable(permissions: string[], actor: UserPrincipal): void {
  if (permissions.some((permission) => !actor.permissions.includes(permission))) {
    throw new ApplicationError({ code: 'ROLE_ASSIGNMENT_FORBIDDEN', status: HttpStatus.FORBIDDEN });
  }
}

export function assertRoleAssignable(role: { code: string, permissions: string[] }, actor: UserPrincipal): void {
  if (role.code === RoleCode.SUPER_ADMIN && !actor.roles.includes(RoleCode.SUPER_ADMIN)) {
    throw new ApplicationError({ code: 'ROLE_ASSIGNMENT_FORBIDDEN', status: HttpStatus.FORBIDDEN });
  }
  assertPermissionsGrantable(role.permissions, actor);
}
