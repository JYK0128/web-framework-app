import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ApplicationError } from '@pkg/shared/common';
import type { Request } from 'express';

import { type IUserAuthService, USER_AUTH_POLICY_OPTIONS, USER_AUTH_SERVICE, type UserAuthPolicyOptions } from '#core/auth/user/user-auth.interface';
import { PrincipalContext } from '#http/contexts/principal.context';
import { SKIP_PASSWORD_EXPIRY_KEY, SKIP_PHONE_VERIFICATION_KEY, SKIP_TWO_FACTOR_SETUP_KEY } from '#http/decorators/auth-mode.decorator';
import type { AuthPrincipal } from '#http/types/principal.type';

type AuthenticatedRequest = Request & { user?: AuthPrincipal, authChannel?: 'http' | 'websocket', socketAuthExpiresAt?: number };
type AuthenticatedSocket = {
  request: AuthenticatedRequest
  handshake: { auth?: { socketToken?: unknown } }
  connected: boolean
  data: { principal?: AuthPrincipal, authExpiryTimer?: ReturnType<typeof setTimeout>, authRevalidationTimer?: ReturnType<typeof setTimeout>, authExpiryCleanup?: () => void }
  once: (event: 'disconnect', listener: () => void) => void
  disconnect: (close?: boolean) => void
};

@Injectable()
export class UserAuthGuard extends AuthGuard('user-jwt') implements CanActivate {
  constructor(
    private readonly principalContext: PrincipalContext,
    private readonly reflector: Reflector,
    @Inject(USER_AUTH_POLICY_OPTIONS) private readonly policy: UserAuthPolicyOptions,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
  ) {
    super();
  }

  override getRequest(context: ExecutionContext): AuthenticatedRequest {
    if (context.getType() === 'ws') {
      const socket = context.switchToWs().getClient<AuthenticatedSocket>();
      const request = socket.request;
      request.authChannel = 'websocket';
      const ticket = socket.handshake.auth?.socketToken;
      if (typeof ticket === 'string' && ticket.length > 0) request.headers.authorization = `Bearer ${ticket}`;
      else delete request.headers.authorization;
      return request;
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    request.authChannel = 'http';
    return request;
  }

  override handleRequest<TUser = AuthPrincipal>(error: unknown, user: TUser | false | null): TUser {
    if (error instanceof ApplicationError) throw error;
    if (isJwtAuthenticationError(error)) throw authenticationRequired();
    if (error instanceof Error) throw error;
    if (error) throw new Error('Authentication strategy failed.', { cause: error });
    if (!user) throw authenticationRequired();
    return user;
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    await super.canActivate(context);
    const request = this.getRequest(context);
    const user = request.user;
    if (!user || user.type !== 'user') throw authenticationRequired();

    const targets = [context.getHandler(), context.getClass()];
    const skipPasswordExpiry = this.reflector.getAllAndOverride<boolean>(SKIP_PASSWORD_EXPIRY_KEY, targets) === true;
    const skipPhoneVerification = this.reflector.getAllAndOverride<boolean>(SKIP_PHONE_VERIFICATION_KEY, targets) === true;
    const skipTwoFactorSetup = this.reflector.getAllAndOverride<boolean>(SKIP_TWO_FACTOR_SETUP_KEY, targets) === true;
    enforcePolicy(user, this.policy, { skipPasswordExpiry, skipPhoneVerification, skipTwoFactorSetup });

    if (context.getType() === 'ws') {
      const socket = context.switchToWs().getClient<AuthenticatedSocket>();
      socket.data.principal = user;
      const expiresAt = request.socketAuthExpiresAt;
      if (!expiresAt) throw authenticationRequired();
      if (socket.data.authExpiryTimer) clearTimeout(socket.data.authExpiryTimer);
      if (!socket.data.authExpiryCleanup) {
        const cleanup = () => {
          if (socket.data.authExpiryTimer) clearTimeout(socket.data.authExpiryTimer);
          if (socket.data.authRevalidationTimer) clearTimeout(socket.data.authRevalidationTimer);
          delete socket.data.authExpiryTimer;
          delete socket.data.authRevalidationTimer;
          delete socket.data.authExpiryCleanup;
        };
        socket.data.authExpiryCleanup = cleanup;
        socket.once('disconnect', cleanup);
      }
      const timer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now() - 1_000));
      timer.unref();
      socket.data.authExpiryTimer = timer;
      this.scheduleSocketRevalidation(socket, user);
    }
    else {
      this.principalContext.setUser(user);
    }
    return true;
  }

  private scheduleSocketRevalidation(socket: AuthenticatedSocket, principal: Extract<AuthPrincipal, { type: 'user' }>): void {
    if (socket.data.authRevalidationTimer) clearTimeout(socket.data.authRevalidationTimer);
    const timer = setTimeout(() => {
      delete socket.data.authRevalidationTimer;
      void this.userAuthService.getAuthenticatedUser(principal).then((user) => {
        if (!user) {
          socket.disconnect(true);
          return;
        }
        if (socket.connected) this.scheduleSocketRevalidation(socket, principal);
      }).catch(() => socket.disconnect(true));
    }, 30_000);
    timer.unref();
    socket.data.authRevalidationTimer = timer;
  }
}

function enforcePolicy(user: Extract<AuthPrincipal, { type: 'user' }>, policy: UserAuthPolicyOptions, skip: { skipPasswordExpiry: boolean, skipPhoneVerification: boolean, skipTwoFactorSetup: boolean }): void {
  if (policy.requirePhoneNumberVerification && !user.phoneNumberVerified && !skip.skipPhoneVerification) {
    throw new ApplicationError({ code: 'IDENTITY_VERIFICATION_REQUIRED', status: HttpStatus.FORBIDDEN });
  }
  if (user.twoFactorSetupRequired && !skip.skipTwoFactorSetup) {
    throw new ApplicationError({ code: 'TWO_FACTOR_SETUP_REQUIRED', status: HttpStatus.FORBIDDEN });
  }
  if (!skip.skipPasswordExpiry && policy.passwordExpirationDays > 0 && user.passwordExpiresAt !== null && Date.now() >= user.passwordExpiresAt) {
    throw new ApplicationError({ code: 'PASSWORD_EXPIRED', status: HttpStatus.FORBIDDEN });
  }
}

function authenticationRequired(): ApplicationError {
  return new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
}

function isJwtAuthenticationError(error: unknown): boolean {
  return error instanceof Error
    && ['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(error.name);
}
