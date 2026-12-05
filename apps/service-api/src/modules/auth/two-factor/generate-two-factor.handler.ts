import { randomBytes } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';
import { encrypt } from '@pkg/shared/server';

import { SECURITY_CONFIG } from '~/app.config';
import { User } from '~/core/database/entities/auth';
import { TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { GenerateTwoFactorCommand } from '~/modules/auth/two-factor/generate-two-factor.command';
import { GenerateTwoFactorResponseDto } from '~/modules/auth/two-factor/generate-two-factor.response.dto';

@Injectable()
@CommandHandler(GenerateTwoFactorCommand)
export class GenerateTwoFactorHandler implements ICommandHandler<GenerateTwoFactorCommand, GenerateTwoFactorResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext) {}

  async execute(): Promise<GenerateTwoFactorResponseDto> {
    if (!SECURITY_CONFIG.twoFactor.enabled && !SECURITY_CONFIG.twoFactor.required) throw new ApplicationError({ code: 'TWO_FACTOR_DISABLED', status: HttpStatus.FORBIDDEN });
    const principal = this.principal.ensureUser();
    return this.em.transactional(async (em) => {
      const user = await em.findOne(User, { id: principal.id }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!user || user.isDeleted || user.isBanned || user.isLocked || user.authVersion !== principal.authVersion) {
        throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
      }
      if (user.twoFactorEnabled) throw new ApplicationError({ code: 'TWO_FACTOR_ALREADY_ENABLED', status: HttpStatus.BAD_REQUEST });
      const secret = toBase32(randomBytes(20));
      const existing = await em.findOne(TwoFactor, { user: user.id }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
      if (existing) {
        if (existing.isLocked) throw new ApplicationError({ code: 'TWO_FACTOR_SETUP_LOCKED', status: HttpStatus.TOO_MANY_REQUESTS });
        existing.secret = encrypt(secret, env.TWO_FACTOR_ENCRYPTION_KEY);
        existing.verified = false;
        existing.lastUsedStep = null;
        existing.deletedAt = null;
        existing.deletedBy = null;
        existing.resetVerificationFailures();
      }
      else {
        em.persist(em.create(TwoFactor, { user: em.getReference(User, user.id), secret: encrypt(secret, env.TWO_FACTOR_ENCRYPTION_KEY), verified: false }));
      }
      return GenerateTwoFactorResponseDto.parse({ secret, digits: SECURITY_CONFIG.twoFactor.digits, periodSeconds: SECURITY_CONFIG.twoFactor.periodSeconds });
    });
  }
}

function toBase32(value: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const byte of value) bits += byte.toString(2).padStart(8, '0');
  let result = '';
  for (let index = 0; index < bits.length; index += 5) {
    result += alphabet[Number.parseInt(bits.slice(index, index + 5).padEnd(5, '0'), 2)];
  }
  return result;
}
