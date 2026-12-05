import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, updateCredentialPassword, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';
import { verifyPassword } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, User } from '~/core/database/entities/auth';
import { ChangePasswordCommand } from '~/modules/auth/credential/change-password.command';
import { ChangePasswordResponseDto } from '~/modules/auth/credential/change-password.response.dto';

@Injectable()
@CommandHandler(ChangePasswordCommand)
export class ChangePasswordHandler implements ICommandHandler<ChangePasswordCommand, ChangePasswordResponseDto> {
  private readonly logger = new Logger(ChangePasswordHandler.name);

  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: ChangePasswordCommand): Promise<ChangePasswordResponseDto> {
    if (!SECURITY_CONFIG.credentialAvailable) throw new ApplicationError({ code: 'CREDENTIAL_AUTH_UNAVAILABLE', status: HttpStatus.FORBIDDEN });
    const user = this.principal.ensureUser();
    if (command.input.newPassword !== command.input.confirmPassword) {
      throw new ApplicationError({ code: 'PASSWORD_CONFIRMATION_MISMATCH', status: HttpStatus.BAD_REQUEST });
    }
    const account = await this.em.findOne(Account, { user: user.id, providerId: Account.PROVIDER_CREDENTIAL });
    if (!account?.password) throw new ApplicationError({ code: 'PASSWORD_CHANGE_UNAVAILABLE', status: HttpStatus.BAD_REQUEST });
    if (Buffer.byteLength(command.input.currentPassword, 'utf8') > SECURITY_CONFIG.password.passwordMaxBytes
      || !await verifyPassword(command.input.currentPassword, account.password)) {
      throw new ApplicationError({ code: 'INVALID_CURRENT_PASSWORD', status: HttpStatus.BAD_REQUEST });
    }
    await this.em.transactional(async (em) => {
      const currentUser = await em.findOne(User, { id: user.id }, { refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!currentUser || currentUser.isDeleted) throw new ApplicationError({ code: 'USER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (currentUser.isBanned || currentUser.isLocked || currentUser.authVersion !== user.authVersion) {
        throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
      }
      const currentAccount = await em.findOne(Account, { user: user.id, providerId: Account.PROVIDER_CREDENTIAL }, {
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!currentAccount?.password) throw new ApplicationError({ code: 'PASSWORD_CHANGE_UNAVAILABLE', status: HttpStatus.BAD_REQUEST });
      if (currentAccount.password !== account.password) throw new ApplicationError({ code: 'INVALID_CURRENT_PASSWORD', status: HttpStatus.BAD_REQUEST });
      await updateCredentialPassword(currentAccount, command.input.newPassword, SECURITY_CONFIG.password);
      currentUser.authVersion += 1;
      await em.flush();
    });
    try {
      // The committed authVersion change already invalidates every old access and refresh token.
      await this.userAuthService.purgeUserTokenStore(user.id);
    }
    catch (error) {
      this.logger.warn(`Password changed but refresh-token cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return ChangePasswordResponseDto.ok();
  }
}
