import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { Role } from '~/core/database/entities/auth.extensions';
import { CreateCustomerMembershipCommand } from '~/modules/membership/create-customer-membership.command';
import { CreateCustomerMembershipResponseDto } from '~/modules/membership/create-customer-membership.response.dto';
import { normalizePermissions } from '~/modules/membership/customer-membership.helpers';

@Injectable()
@CommandHandler(CreateCustomerMembershipCommand)
export class CreateCustomerMembershipHandler implements ICommandHandler<CreateCustomerMembershipCommand, CreateCustomerMembershipResponseDto> {
  constructor(private readonly em: AppEntityManager) {}
  async execute(command: CreateCustomerMembershipCommand): Promise<CreateCustomerMembershipResponseDto> {
    const input = command.input;
    const code = input.code.trim().toLowerCase();
    try {
      return await this.em.transactional(async (em) => {
        if (await em.findOne(Role, { code }, { filters: false })) {
          throw new ApplicationError({ code: 'CUSTOMER_MEMBERSHIP_CODE_ALREADY_EXISTS', status: HttpStatus.CONFLICT });
        }
        const role = em.create(Role, {
          code,
          label: input.label.trim(),
          description: input.description?.trim() || null,
          isSystem: false,
          permissions: await normalizePermissions(em, input.permissions),
        });
        em.persist(role);
        await em.flush();
        return CreateCustomerMembershipResponseDto.parseEntity(role, 0);
      });
    }
    catch (error) {
      if (error instanceof UniqueConstraintViolationException && error.message.includes('role_code_unique')) {
        throw new ApplicationError({ code: 'CUSTOMER_MEMBERSHIP_CODE_ALREADY_EXISTS', status: HttpStatus.CONFLICT });
      }
      throw error;
    }
  }
}
