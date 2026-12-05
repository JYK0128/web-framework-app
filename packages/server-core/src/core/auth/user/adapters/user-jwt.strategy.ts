import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ApplicationError } from '@pkg/shared/common';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { verifiedUserJwtClaimsSchema } from '#core/auth/user/adapters/user-jwt.claims';
import { getCredentialPasswordExpiresAt } from '#core/auth/user/credential-password';
import { AUTH_READER, type AuthReader, type IUserAuthService, USER_AUTH_POLICY_OPTIONS, USER_AUTH_SERVICE, USER_JWT_OPTIONS, type UserAuthPolicyOptions, type UserJwtOptions } from '#core/auth/user/user-auth.interface';
import type { AuthPrincipal } from '#http/types/principal.type';

type AuthRequest = Request & { authChannel?: 'http' | 'websocket', socketAuthExpiresAt?: number };

@Injectable()
export class UserJwtStrategy extends PassportStrategy(Strategy, 'user-jwt', true) {
  constructor(
    @Inject(USER_JWT_OPTIONS) options: UserJwtOptions,
    @Inject(AUTH_READER) private readonly reader: AuthReader,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
    @Inject(USER_AUTH_POLICY_OPTIONS) private readonly policy: UserAuthPolicyOptions,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: options.secret,
      issuer: options.issuer,
      audience: options.audience,
      algorithms: ['HS256'],
      passReqToCallback: true,
    });
  }

  async validate(request: AuthRequest, payload: unknown): Promise<Extract<AuthPrincipal, { type: 'user' }>> {
    const result = verifiedUserJwtClaimsSchema.safeParse(payload);
    if (!result.success) throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    const claims = result.data;
    if ((request.authChannel === 'websocket') !== (claims.tokenUse === 'socket')) {
      throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    }
    if (request.authChannel === 'websocket') request.socketAuthExpiresAt = claims.exp * 1000;
    const [user, familyValid] = await Promise.all([
      this.reader.findUserById(claims.sub),
      this.userAuthService.isTokenFamilyValid(claims.familyId),
    ]);
    if (!familyValid) throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    if (!user || user.isDeleted || user.isBanned || user.isLocked || !user.role) {
      throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    }
    if (this.policy.requireEmailVerification && !user.emailVerified) {
      throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    }
    if (claims.authVersion !== user.authVersion
      || claims.roleId !== user.role.id
      || claims.roleAuthVersion !== user.role.authVersion) {
      throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
    }
    const account = this.policy.passwordExpirationDays > 0 ? await this.reader.findCredentialAccount(user.id) : null;
    return {
      type: 'user',
      id: user.id,
      tokenExpiresAt: claims.exp * 1_000,
      authVersion: claims.authVersion,
      roleId: claims.roleId,
      roleAuthVersion: claims.roleAuthVersion,
      roles: [user.role.code],
      permissions: user.role.permissions,
      phoneNumberVerified: user.phoneNumberVerified,
      twoFactorSetupRequired: this.policy.twoFactorRequired && !user.twoFactorEnabled,
      passwordExpiresAt: account?.password ? getCredentialPasswordExpiresAt(account, { expirationDays: this.policy.passwordExpirationDays, changeDeferDays: this.policy.passwordChangeDeferDays }) : null,
      tokenFamilyId: claims.familyId,
    };
  }
}
