import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { User } from '~/core/database/entities/auth';
import { TwoFactor } from '~/core/database/entities/auth.extensions';
import { ResetOperatorTwoFactorCommand } from '~/modules/operator/access/reset-operator-two-factor.command';
import { ResetOperatorTwoFactorResponseDto } from '~/modules/operator/access/reset-operator-two-factor.response.dto';

@Injectable()
@CommandHandler(ResetOperatorTwoFactorCommand)
export class ResetOperatorTwoFactorHandler implements ICommandHandler<ResetOperatorTwoFactorCommand, ResetOperatorTwoFactorResponseDto> {
  private readonly logger = new Logger(ResetOperatorTwoFactorHandler.name);

  constructor(private readonly em: AppEntityManager, @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService) {}

  async execute(command: ResetOperatorTwoFactorCommand): Promise<ResetOperatorTwoFactorResponseDto> {
    const operatorId = command.input.operatorId;
    await this.em.transactional(async (em) => {
      const operator = await em.findOne(User, { id: operatorId }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!operator) throw new ApplicationError({ code: 'OPERATOR_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (operator.deletedAt) throw new ApplicationError({ code: 'DELETED_OPERATOR_CANNOT_BE_MODIFIED', status: HttpStatus.CONFLICT });
      const twoFactor = await em.findOne(TwoFactor, { user: operator.id }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (twoFactor) {
        twoFactor.resetVerificationFailures();
        em.remove(twoFactor);
      }
      operator.twoFactorEnabled = false;
      operator.authVersion += 1;
      await em.flush();
    });
    try {
      await this.userAuthService.purgeUserTokenStore(operatorId);
    }
    catch (error) {
      this.logger.warn(`운영자 2단계 인증 초기화 후 세션 토큰 정리에 실패했습니다. 오류 유형: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
    return ResetOperatorTwoFactorResponseDto.ok();
  }
}
