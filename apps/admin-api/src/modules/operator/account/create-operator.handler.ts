import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';
import { assertPasswordPolicy } from '@pkg/shared/policy';
import { encrypt, hashPassword, hashWithSecret } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, Profile, User } from '~/core/database/entities/auth';
import { Role } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { authEmailIdentityLockKey } from '~/modules/auth/auth.key';
import { assertRoleAssignable } from '~/modules/auth/authorization.helpers';
import { RequestEmailVerificationCommand } from '~/modules/auth/email-verification/request-email-verification.command';
import { RequestEmailVerificationRequestDto } from '~/modules/auth/email-verification/request-email-verification.request.dto';
import { CreateOperatorCommand } from '~/modules/operator/account/create-operator.command';
import { CreateOperatorResponseDto } from '~/modules/operator/account/create-operator.response.dto';

@Injectable()
@CommandHandler(CreateOperatorCommand)
export class CreateOperatorHandler implements ICommandHandler<CreateOperatorCommand, CreateOperatorResponseDto> {
  private readonly logger = new Logger(CreateOperatorHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly commandBus: CommandBus,
    private readonly principal: PrincipalContext,
  ) {}

  async execute(command: CreateOperatorCommand): Promise<CreateOperatorResponseDto> {
    assertPasswordPolicy(command.input.password, SECURITY_CONFIG.password);
    const normalizedEmail = command.input.email.trim().toLowerCase();
    const email = {
      encrypted: encrypt(normalizedEmail, env.PII_ENCRYPTION_KEY),
      hash: hashWithSecret(normalizedEmail, env.PII_HASH_KEY),
    };
    const passwordHash = await hashPassword(command.input.password);
    let operator: User;
    try {
      operator = await this.em.transactional(async (em) => {
        await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [authEmailIdentityLockKey(email.hash)], 'run');
        if (await em.findOne(User, { profile: { emailHash: email.hash } }, { filters: false })) {
          throw new ApplicationError({ code: 'OPERATOR_EMAIL_ALREADY_EXISTS', status: HttpStatus.CONFLICT });
        }
        const role = await em.findOne(Role, { code: command.input.role }, {
          filters: false,
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!role || role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_FOUND', status: HttpStatus.NOT_FOUND });
        assertRoleAssignable(role, this.principal.ensureUser());

        const operator = em.create(User, {
          emailVerified: !SECURITY_CONFIG.registration.requireEmailVerification,
          role,
        });
        const profile = em.create(Profile, {
          user: operator,
          name: command.input.name.trim(),
          emailEncrypted: email.encrypted,
          emailHash: email.hash,
        });
        const account = em.create(Account, {
          user: operator,
          accountId: operator.id,
          providerId: Account.PROVIDER_CREDENTIAL,
          password: passwordHash,
          metadata: { passwordUpdatedAt: new Date(), passwordHistory: [] },
        });
        em.persist([operator, profile, account]);
        await em.flush();
        return operator;
      });
    }
    catch (error) {
      if (isEmailUniqueViolation(error)) throw new ApplicationError({ code: 'OPERATOR_EMAIL_ALREADY_EXISTS', status: HttpStatus.CONFLICT });
      throw error;
    }
    const emailVerificationRequired = SECURITY_CONFIG.registration.requireEmailVerification;
    let emailVerificationQueued = false;
    if (emailVerificationRequired) {
      try {
        const result = await this.commandBus.execute(new RequestEmailVerificationCommand(
          RequestEmailVerificationRequestDto.parse({ email: command.input.email }),
        ));
        emailVerificationQueued = result.accepted;
      }
      catch (error) {
        this.logger.warn(`운영자 이메일 인증 메일 발송 요청을 등록하지 못했습니다. 오류 유형: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
    }
    return CreateOperatorResponseDto.parseEntity(operator, emailVerificationRequired, emailVerificationQueued);
  }
}

function isEmailUniqueViolation(error: unknown): error is UniqueConstraintViolationException {
  return error instanceof UniqueConstraintViolationException && error.message.includes('profile_emailHash_unique');
}
