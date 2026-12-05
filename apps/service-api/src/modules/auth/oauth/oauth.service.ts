import { createHash, randomUUID } from 'node:crypto';

import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { type AuthUser, type IUserAuthService, type TokenPairResult, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { filterOAuthProviderConfigs, type OAuthIdentity, type OAuthProviderConfig, OAuthProviderService, type PublicOAuthProvider } from '@pkg/server-core/oauth';
import { ApplicationError } from '@pkg/shared/common';
import { decrypt, encrypt, hashWithSecret } from '@pkg/shared/server';
import { isEmail } from 'class-validator';
import type { Request, Response } from 'express';

import { SECURITY_CONFIG } from '~/app.config';
import { Account, Profile, User } from '~/core/database/entities/auth';
import { Role, TwoFactor } from '~/core/database/entities/auth.extensions';
import { env } from '~/env';
import { authEmailIdentityLockKey, AuthKvStoreKey } from '~/modules/auth/auth.key';
import { RequestEmailVerificationCommand } from '~/modules/auth/email-verification/request-email-verification.command';
import { RequestEmailVerificationRequestDto } from '~/modules/auth/email-verification/request-email-verification.request.dto';
import { ensureEmailNotificationConfigured } from '~/modules/system-config/notification/service-email-config.helper';
import { SystemContext } from '~/modules/system-config/system.context';

export type OAuthCompletion = {
  requiresTwoFactor: false
  tokens: TokenPairResult
  returnTo: string
} | {
  requiresTwoFactor: true
  twoFactorChallengeToken: string
  challengeTtlSeconds: number
  returnTo: string
};

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);

  constructor(
    private readonly em: AppEntityManager,
    private readonly oauthProvider: OAuthProviderService,
    private readonly systemContext: SystemContext,
    private readonly kvStore: KvStore,
    private readonly commandBus: CommandBus,
    @Inject(USER_AUTH_SERVICE) private readonly authService: IUserAuthService,
  ) {}

  async getEnabledProviders(): Promise<PublicOAuthProvider[]> {
    if (!SECURITY_CONFIG.oauthAvailable) return [];
    return this.oauthProvider.listProviders(await this.getProviderMap());
  }

  async begin(request: Request, response: Response, providerId: string, callbackUrl: string, returnTo: string): Promise<void> {
    if (!SECURITY_CONFIG.oauthAvailable) throw new ApplicationError({ code: 'OAUTH_UNAVAILABLE', status: HttpStatus.FORBIDDEN });
    await this.oauthProvider.begin(request, response, providerId, await this.getProviderMap(), callbackUrl, returnTo);
  }

  async complete(request: Request, response: Response, providerId: string, callbackUrl: string): Promise<OAuthCompletion> {
    if (!SECURITY_CONFIG.oauthAvailable) throw new ApplicationError({ code: 'OAUTH_UNAVAILABLE', status: HttpStatus.FORBIDDEN });
    const { identity, returnTo } = await this.oauthProvider.complete(
      request,
      response,
      providerId,
      await this.getProviderMap(),
      callbackUrl,
    );
    const result = await this.em.transactional(async (em) => {
      const lockKeys = [oauthIdentityLockKey(providerId, identity.id)];
      if (identity.email) {
        const normalizedEmail = identity.email.trim().toLowerCase();
        lockKeys.push(authEmailIdentityLockKey(hashWithSecret(normalizedEmail, env.PII_HASH_KEY)));
      }
      lockKeys.sort();
      for (const key of lockKeys) {
        await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [key], 'run');
      }
      const user = await this.findOrCreateUser(em, providerId, identity);
      this.assertAccountCanLogin(user);
      if (SECURITY_CONFIG.registration.requireEmailVerification && !user.emailVerified) {
        await ensureEmailNotificationConfigured(this.systemContext);
        const profile = user.profile;
        if (!profile) throw new ApplicationError({ code: 'USER_PROFILE_NOT_FOUND', status: HttpStatus.INTERNAL_SERVER_ERROR });
        return { emailVerificationRequired: true, email: decrypt(profile.emailEncrypted, env.PII_ENCRYPTION_KEY) } as const;
      }
      if (user.twoFactorEnabled && (SECURITY_CONFIG.twoFactor.required || SECURITY_CONFIG.twoFactor.enabled)) {
        const twoFactor = await em.findOne(TwoFactor, { user: user.id, verified: true }, {
          filters: false,
          refresh: true,
          lockMode: LockMode.PESSIMISTIC_WRITE,
        });
        if (!twoFactor) throw new ApplicationError({ code: 'TWO_FACTOR_SETUP_UNAVAILABLE', status: HttpStatus.UNAUTHORIZED });
        if (twoFactor.isLockedAt(new Date())) throw new ApplicationError({ code: 'TWO_FACTOR_LOCKED', status: HttpStatus.TOO_MANY_REQUESTS });
        const role = user.role;
        if (!role || role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_ASSIGNED', status: HttpStatus.FORBIDDEN });
        return {
          challenge: { userId: user.id, authVersion: user.authVersion, roleId: role.id, roleAuthVersion: role.authVersion },
        } as const;
      }
      user.updateMetadata({ lastLoginAt: new Date(), failedLoginAttempts: 0, loginFailureWindowStartedAt: null, lockedUntil: null });
      await em.flush();
      return { user: this.toAuthUser(user) } as const;
    });
    if ('emailVerificationRequired' in result) {
      try {
        await this.commandBus.execute(new RequestEmailVerificationCommand(
          RequestEmailVerificationRequestDto.parse({ email: result.email }),
        ));
      }
      catch (error) {
        this.logger.warn(`OAuth account email verification could not be queued. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
      throw new ApplicationError({ code: 'EMAIL_VERIFICATION_REQUIRED', status: HttpStatus.FORBIDDEN });
    }
    if ('challenge' in result && result.challenge) {
      const twoFactorChallengeToken = randomUUID();
      const challengeTtlSeconds = SECURITY_CONFIG.twoFactor.challengeTtlSeconds;
      await this.kvStore.set(
        AuthKvStoreKey.twoFactorLoginChallenge(twoFactorChallengeToken),
        JSON.stringify({ ...result.challenge, method: 'oauth', rememberMe: false, attempts: 0 }),
        challengeTtlSeconds,
      );
      await this.kvStore.hSetAndExtendTtl(
        AuthKvStoreKey.pendingTwoFactorLoginChallenges(result.challenge.userId),
        twoFactorChallengeToken,
        '1',
        challengeTtlSeconds,
      );
      return { requiresTwoFactor: true, twoFactorChallengeToken, challengeTtlSeconds, returnTo };
    }
    return { requiresTwoFactor: false, tokens: await this.authService.login(result.user), returnTo };
  }

  private toAuthUser(user: User): AuthUser {
    return {
      id: user.id,
      authVersion: user.authVersion,
      emailVerified: user.emailVerified,
      phoneNumberVerified: user.phoneNumberVerified,
      twoFactorEnabled: user.twoFactorEnabled,
      isDeleted: user.isDeleted,
      isBanned: user.isBanned,
      isLocked: user.isLocked,
      role: user.role
        ? { id: user.role.id, code: user.role.code, permissions: user.role.permissions ?? [], authVersion: user.role.authVersion }
        : null,
    };
  }

  private async findOrCreateUser(em: AppEntityManager, providerId: string, identity: OAuthIdentity): Promise<User> {
    const account = await em.findOne(Account, { providerId, accountId: identity.id }, { populate: ['user', 'user.role', 'user.profile'], filters: false });
    if (account) return account.user;

    if (!identity.email || !isEmail(identity.email) || !identity.emailVerified) {
      throw new ApplicationError({ code: 'OAUTH_VERIFIED_EMAIL_REQUIRED', status: HttpStatus.FORBIDDEN });
    }
    const normalizedEmail = identity.email.trim().toLowerCase();
    const emailHash = hashWithSecret(normalizedEmail, env.PII_HASH_KEY);
    let user = await em.findOne(User, { profile: { emailHash } }, { populate: ['role', 'profile'], filters: false });
    if (user) {
      if (!user.emailVerified) {
        user.emailVerified = true;
        await em.flush();
      }
    }
    else {
      if (!SECURITY_CONFIG.registration.allowRegistration) throw new ApplicationError({ code: 'REGISTRATION_DISABLED', status: HttpStatus.FORBIDDEN });
      const roleCode = SECURITY_CONFIG.registration.oauthDefaultRoleCode;
      if (!roleCode) throw new ApplicationError({ code: 'REGISTRATION_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
      const role = await em.findOne(Role, { code: roleCode }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!role || role.deletedAt) throw new ApplicationError({ code: 'REGISTRATION_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
      user = em.create(User, { emailVerified: identity.emailVerified, role });
      const profile = em.create(Profile, {
        user,
        emailEncrypted: encrypt(normalizedEmail, env.PII_ENCRYPTION_KEY),
        emailHash,
        name: identity.name.trim().slice(0, 120) || normalizedEmail,
      });
      em.persist([user, profile]);
      await em.flush();
    }

    const linkedAccount = em.create(Account, { user, providerId, accountId: identity.id });
    em.persist(linkedAccount);
    await em.flush();
    return user;
  }

  private assertAccountCanLogin(user: User): void {
    if (user.isDeleted) throw new ApplicationError({ code: 'ACCOUNT_DELETED', status: HttpStatus.FORBIDDEN });
    if (user.isBanned) throw new ApplicationError({ code: 'ACCOUNT_BANNED', status: HttpStatus.FORBIDDEN });
    if (user.isLocked) throw new ApplicationError({ code: 'ACCOUNT_LOCKED', status: HttpStatus.FORBIDDEN });
    if (!user.role || user.role.deletedAt) throw new ApplicationError({ code: 'ROLE_NOT_ASSIGNED', status: HttpStatus.FORBIDDEN });
  }

  private async getProviderMap(): Promise<Record<string, OAuthProviderConfig>> {
    const { oauth } = await this.systemContext.getConfig();
    if (!oauth || typeof oauth !== 'object' || Array.isArray(oauth)) return {};
    return filterOAuthProviderConfigs(oauth as Record<string, OAuthProviderConfig>);
  }
}

function oauthIdentityLockKey(providerId: string, accountId: string): string {
  return createHash('sha256').update(`oauth-account:${providerId}:${accountId}`).digest('hex');
}
