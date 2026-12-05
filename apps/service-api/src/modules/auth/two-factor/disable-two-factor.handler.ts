import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, matchTotpStep, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';
import { decrypt } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { User } from '~/core/database/entities/auth';
import { TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { DisableTwoFactorCommand } from '~/modules/auth/two-factor/disable-two-factor.command';
import { DisableTwoFactorResponseDto } from '~/modules/auth/two-factor/disable-two-factor.response.dto';

@Injectable()
@CommandHandler(DisableTwoFactorCommand)
export class DisableTwoFactorHandler implements ICommandHandler<DisableTwoFactorCommand, DisableTwoFactorResponseDto> {
  private readonly logger = new Logger(DisableTwoFactorHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly principal: PrincipalContext,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
  ) {}

  async execute(command: DisableTwoFactorCommand): Promise<DisableTwoFactorResponseDto> {
    if (SECURITY_CONFIG.twoFactor.required) throw new ApplicationError({ code: 'TWO_FACTOR_REQUIRED', status: HttpStatus.FORBIDDEN });
    const principal = this.principal.ensureUser();
    const userId = principal.id;
    const result = await this.em.transactional(async (em) => {
      const user = await em.findOne(User, { id: userId }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!user || user.isDeleted || user.isBanned || user.isLocked || user.authVersion !== principal.authVersion) {
        throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
      }
      if (!user.twoFactorEnabled) throw new ApplicationError({ code: 'TWO_FACTOR_DISABLED', status: HttpStatus.BAD_REQUEST });

      const twoFactor = await em.findOne(TwoFactor, { user: user.id, verified: true }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!twoFactor) throw new ApplicationError({ code: 'TWO_FACTOR_SETUP_UNAVAILABLE', status: HttpStatus.BAD_REQUEST });

      const now = new Date();
      if (twoFactor.isLockedAt(now)) return new ApplicationError({ code: 'TWO_FACTOR_LOCKED', status: HttpStatus.TOO_MANY_REQUESTS });

      const matchedStep = matchTotpStep(decrypt(twoFactor.secret, env.TWO_FACTOR_ENCRYPTION_KEY), command.input.code, SECURITY_CONFIG.twoFactor, now.getTime());
      if (matchedStep === null || (typeof twoFactor.lastUsedStep === 'number' && matchedStep <= twoFactor.lastUsedStep)) {
        twoFactor.recordVerificationFailure(now, SECURITY_CONFIG.lockout.maxFailureAttempts, TimeUtil.ms.minute(SECURITY_CONFIG.lockout.lockoutDurationMinutes));
        return new ApplicationError({ code: 'INVALID_TWO_FACTOR_CODE', status: HttpStatus.UNAUTHORIZED });
      }

      user.twoFactorEnabled = false;
      user.authVersion += 1;
      em.remove(twoFactor);
      return null;
    });
    if (result) throw result;
    try {
      await this.userAuthService.purgeUserTokenStore(userId);
    }
    catch (error) {
      this.logger.warn(`2단계 인증 비활성화 후 세션 토큰 정리에 실패했습니다. 오류 유형: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return DisableTwoFactorResponseDto.parse({ enabled: false });
  }
}
