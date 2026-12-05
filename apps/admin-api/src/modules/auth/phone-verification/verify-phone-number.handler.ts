import { randomUUID } from 'node:crypto';

import { LockMode, UniqueConstraintViolationException } from '@mikro-orm/core';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { KvStore } from '@pkg/server-core/kv-store';
import { PhoneIdentityService } from '@pkg/server-core/phone-identity';
import { ApplicationError, jsonSafeParse } from '@pkg/shared/common';
import { encrypt, hashWithSecret } from '@pkg/shared/server';

import { Profile, User } from '~/core/database/entities/auth';
import { env } from '~/env';
import { AuthKvStoreKey } from '~/modules/auth/auth.key';
import { VerifyPhoneNumberCommand } from '~/modules/auth/phone-verification/verify-phone-number.command';
import { VerifyPhoneNumberResponseDto } from '~/modules/auth/phone-verification/verify-phone-number.response.dto';

@Injectable()
@CommandHandler(VerifyPhoneNumberCommand)
export class VerifyPhoneNumberHandler implements ICommandHandler<VerifyPhoneNumberCommand, VerifyPhoneNumberResponseDto> {
  private readonly logger = new Logger(VerifyPhoneNumberHandler.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly principal: PrincipalContext,
    private readonly phoneIdentity: PhoneIdentityService,
    private readonly kvStore: KvStore,
  ) {}

  async execute(command: VerifyPhoneNumberCommand): Promise<VerifyPhoneNumberResponseDto> {
    const identityVerificationId = command.input.identityVerificationId;
    const principal = this.principal.ensureUser();
    const userId = principal.id;
    const challengeKey = AuthKvStoreKey.phoneVerificationChallenge(identityVerificationId);
    const challengeValue = await this.kvStore.get<string>(challengeKey);
    const challenge = jsonSafeParse<{ userId?: unknown, authVersion?: unknown }>(challengeValue);
    const ttlSeconds = await this.kvStore.getTtlSeconds(challengeKey);
    if (typeof challengeValue !== 'string'
      || challenge?.userId !== userId
      || challenge.authVersion !== principal.authVersion
      || ttlSeconds === null
      || ttlSeconds <= 0) {
      throw invalidVerificationChallenge();
    }

    const processingLockKey = `${challengeKey}:processing`;
    const processingLockId = randomUUID();
    if (!await this.kvStore.setIfAbsent(processingLockKey, processingLockId, Math.min(ttlSeconds, 120))) {
      throw invalidVerificationChallenge();
    }

    try {
      const identity = await this.phoneIdentity.verify(identityVerificationId);
      const phoneNumberHash = hashWithSecret(identity.phoneNumber, env.PII_HASH_KEY);
      await this.em.transactional(async (em) => {
        const user = await em.findOne(User, { id: userId }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!user || user.isDeleted) throw new ApplicationError({ code: 'USER_NOT_FOUND', status: HttpStatus.NOT_FOUND });
        if (user.isBanned || user.isLocked || user.authVersion !== principal.authVersion) {
          throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
        }
        const profile = await em.findOne(Profile, { user: user.id }, { filters: false, refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });

        const existing = await em.findOne(Profile, { phoneNumberHash, user: { id: { $ne: user.id } } }, { filters: false });
        if (existing) throw new ApplicationError({ code: 'IDENTITY_ALREADY_REGISTERED', status: HttpStatus.CONFLICT });

        await this.processIdentityProfile(em, user, profile, identity);
        profile.phoneNumberEncrypted = encrypt(identity.phoneNumber, env.PII_ENCRYPTION_KEY);
        profile.phoneNumberHash = phoneNumberHash;
        user.phoneNumberVerified = true;
        profile.name = identity.name;
        await em.flush();
      });
      try {
        if (!await this.kvStore.delIfValue(challengeKey, challengeValue)) {
          this.logger.warn('Phone verification committed but its challenge was already absent or changed.');
        }
        await this.kvStore.hDel(AuthKvStoreKey.pendingPhoneVerificationChallenges(userId), identityVerificationId);
      }
      catch (error) {
        this.logger.warn(`Phone verification committed but challenge cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
    }
    catch (error) {
      if (error instanceof UniqueConstraintViolationException) {
        throw new ApplicationError({ code: 'IDENTITY_ALREADY_REGISTERED', status: HttpStatus.CONFLICT });
      }
      throw error;
    }
    finally {
      try {
        await this.kvStore.delIfValue(processingLockKey, processingLockId);
      }
      catch (error) {
        this.logger.warn(`Phone verification processing lock cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
    }
    return VerifyPhoneNumberResponseDto.ok();
  }

  private async processIdentityProfile(em: AppEntityManager, user: User, profile: Profile, identity: Awaited<ReturnType<PhoneIdentityService['verify']>>): Promise<void> {
    const ciHash = identity.ci ? hashWithSecret(identity.ci, env.PII_HASH_KEY) : undefined;
    const diHash = identity.di ? hashWithSecret(identity.di, env.PII_HASH_KEY) : undefined;
    if (user.phoneNumberVerified && !ciHash && !diHash) {
      throw new ApplicationError({ code: 'IDENTITY_VERIFICATION_DATA_MISSING', status: HttpStatus.BAD_REQUEST });
    }
    await this.verifyProfileIdentity(em, user, profile, ciHash, diHash);

    if (!profile.ciHash && ciHash) profile.ciHash = ciHash;
    if (!profile.diHash && diHash) profile.diHash = diHash;
  }

  private async verifyProfileIdentity(em: AppEntityManager, user: User, profile: Profile, ciHash?: string, diHash?: string): Promise<void> {
    if (profile.ciHash || profile.diHash) {
      this.assertSameIdentity(profile, ciHash, diHash);
      return;
    }
    if (ciHash || diHash) await this.assertIdentityIsUnclaimed(em, user, ciHash, diHash);
  }

  private assertSameIdentity(profile: Profile, ciHash?: string, diHash?: string): void {
    const hasMatchingIdentity = Boolean(
      (profile.ciHash && ciHash && profile.ciHash === ciHash)
      || (profile.diHash && diHash && profile.diHash === diHash),
    );
    const hasConflictingIdentity = Boolean(
      (profile.ciHash && ciHash && profile.ciHash !== ciHash)
      || (profile.diHash && diHash && profile.diHash !== diHash),
    );
    if (!hasMatchingIdentity || hasConflictingIdentity) throw new ApplicationError({ code: 'IDENTITY_MISMATCH', status: HttpStatus.BAD_REQUEST });
  }

  private async assertIdentityIsUnclaimed(em: AppEntityManager, user: User, ciHash?: string, diHash?: string): Promise<void> {
    const conditions = [
      ...(ciHash ? [{ ciHash }] : []),
      ...(diHash ? [{ diHash }] : []),
    ];
    const existingIdentity = await em.findOne(Profile, {
      $or: conditions,
      user: { id: { $ne: user.id } },
    }, { filters: false });
    if (existingIdentity) throw new ApplicationError({ code: 'IDENTITY_ALREADY_REGISTERED', status: HttpStatus.CONFLICT });
  }
}

function invalidVerificationChallenge(): ApplicationError {
  return new ApplicationError({ code: 'INVALID_IDENTITY_VERIFICATION_ID', status: HttpStatus.BAD_REQUEST });
}
