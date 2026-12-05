import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';
import { assertPasswordPolicy } from '@pkg/shared/policy';
import { encrypt, hashPassword, hashWithSecret } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, Profile, User } from '~/core/database/entities/auth';
import { Role, RoleCode } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { RegisterCommand } from '~/modules/auth/account/register.command';
import { RegisterResponseDto } from '~/modules/auth/account/register.response.dto';
import { authEmailIdentityLockKey } from '~/modules/auth/auth.key';
import { RequestEmailVerificationCommand } from '~/modules/auth/email-verification/request-email-verification.command';
import { RequestEmailVerificationRequestDto } from '~/modules/auth/email-verification/request-email-verification.request.dto';
import { ensureEmailNotificationConfigured } from '~/modules/system-config/notification/service-email-config.helper';
import { SystemContext } from '~/modules/system-config/system.context';

@Injectable()
@CommandHandler(RegisterCommand)
export class RegisterHandler implements ICommandHandler<RegisterCommand, RegisterResponseDto> {
  private readonly logger = new Logger(RegisterHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly commandBus: CommandBus,
    private readonly systemContext: SystemContext,
  ) {}

  async execute(command: RegisterCommand): Promise<RegisterResponseDto> {
    if (!SECURITY_CONFIG.registration.allowRegistration) throw new ApplicationError({ code: 'REGISTRATION_DISABLED', status: HttpStatus.FORBIDDEN });
    if (!SECURITY_CONFIG.credentialAvailable) throw new ApplicationError({ code: 'CREDENTIAL_AUTH_UNAVAILABLE', status: HttpStatus.FORBIDDEN });
    assertPasswordPolicy(command.input.password, SECURITY_CONFIG.password);
    if (SECURITY_CONFIG.registration.requireEmailVerification) await ensureEmailNotificationConfigured(this.systemContext);

    const email = command.input.email.trim().toLowerCase();
    const emailHash = hashWithSecret(email, env.PII_HASH_KEY);
    const passwordHash = await hashPassword(command.input.password);
    let created: boolean;
    try {
      created = await this.em.transactional(async (em) => {
        await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [authEmailIdentityLockKey(emailHash)], 'run');
        if (await em.findOne(User, { profile: { emailHash } }, { filters: false })) return false;

        const role = await em.findOne(Role, { code: RoleCode.MEMBER }, {
          filters: false,
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!role || role.deletedAt) throw new ApplicationError({ code: 'REGISTRATION_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });

        const user = em.create(User, {
          emailVerified: !SECURITY_CONFIG.registration.requireEmailVerification,
          role,
        });
        const profile = em.create(Profile, {
          user,
          name: command.input.name.trim(),
          emailEncrypted: encrypt(email, env.PII_ENCRYPTION_KEY),
          emailHash,
        });
        const account = em.create(Account, {
          user,
          accountId: user.id,
          providerId: Account.PROVIDER_CREDENTIAL,
          password: passwordHash,
          metadata: { passwordUpdatedAt: new Date(), passwordHistory: [] },
        });
        em.persist([user, profile, account]);
        await em.flush();
        return true;
      });
    }
    catch (error) {
      if (isEmailUniqueViolation(error)) return registrationAccepted();
      throw error;
    }
    if (!created) return registrationAccepted();

    if (SECURITY_CONFIG.registration.requireEmailVerification) {
      try {
        await this.commandBus.execute(new RequestEmailVerificationCommand(
          RequestEmailVerificationRequestDto.parse({ email }),
        ));
      }
      catch (error) {
        this.logger.warn(`Registration email verification could not be queued. Error type: ${getErrorType(error)}`);
      }
    }
    return registrationAccepted();
  }
}

function registrationAccepted(): RegisterResponseDto {
  return RegisterResponseDto.parse({ emailVerificationRequired: SECURITY_CONFIG.registration.requireEmailVerification });
}

function isEmailUniqueViolation(error: unknown): error is UniqueConstraintViolationException {
  return error instanceof UniqueConstraintViolationException && error.message.includes('profile_emailHash_unique');
}

function getErrorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
