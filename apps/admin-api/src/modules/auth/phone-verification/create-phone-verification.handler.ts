import { randomUUID } from 'node:crypto';

import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { KvStore } from '@pkg/server-core/kv-store';
import { ApplicationError, TimeUtil } from '@pkg/shared/common';

import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { CreatePhoneVerificationCommand } from '~/modules/auth/phone-verification/create-phone-verification.command';
import { CreatePhoneVerificationResponseDto } from '~/modules/auth/phone-verification/create-phone-verification.response.dto';

const PHONE_VERIFICATION_TTL_SECONDS = TimeUtil.s.minute(10);

@Injectable()
@CommandHandler(CreatePhoneVerificationCommand)
export class CreatePhoneVerificationHandler implements ICommandHandler<CreatePhoneVerificationCommand, CreatePhoneVerificationResponseDto> {
  constructor(private readonly principal: PrincipalContext, private readonly kvStore: KvStore) {}

  async execute(_command: CreatePhoneVerificationCommand): Promise<CreatePhoneVerificationResponseDto> {
    const principal = this.principal.ensureUser();
    const userId = principal.id;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const identityVerificationId = `idv_${randomUUID()}`;
      const created = await this.kvStore.setIfAbsent(
        AuthKvStoreKey.phoneVerificationChallenge(identityVerificationId),
        JSON.stringify({ userId, authVersion: principal.authVersion }),
        PHONE_VERIFICATION_TTL_SECONDS,
      );
      if (!created) continue;
      await this.kvStore.hSetAndExtendTtl(
        AuthKvStoreKey.pendingPhoneVerificationChallenges(userId),
        identityVerificationId,
        '1',
        PHONE_VERIFICATION_TTL_SECONDS,
      );
      return CreatePhoneVerificationResponseDto.parse({ identityVerificationId });
    }
    throw new ApplicationError({ code: 'IDENTITY_VERIFICATION_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
  }
}
