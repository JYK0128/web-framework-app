import { Body, Controller, Headers, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { NoStore, Permissions, Public, SwaggerApiResponse, UserAuth } from '@pkg/server-core/http/decorators';
import { createBodyIdentityRateLimitTracker, verifySignedAnonymousClientId } from '@pkg/server-core/http/rate-limit-tracker';
import { ServicePermission } from '@pkg/shared';

import { env } from '~/env';
import { LoginCommand } from '~/modules/auth/session/login.command';
import { LoginRequestDto } from '~/modules/auth/session/login.request.dto';
import { LoginResponseDto } from '~/modules/auth/session/login.response.dto';
import { LogoutCommand } from '~/modules/auth/session/logout.command';
import { LogoutRequestDto } from '~/modules/auth/session/logout.request.dto';
import { LogoutResponseDto } from '~/modules/auth/session/logout.response.dto';
import { RefreshCommand } from '~/modules/auth/session/refresh.command';
import { RefreshRequestDto } from '~/modules/auth/session/refresh.request.dto';
import { RefreshResponseDto } from '~/modules/auth/session/refresh.response.dto';
import { SocketTokenCommand } from '~/modules/auth/session/socket-token.command';
import { SocketTokenResponseDto } from '~/modules/auth/session/socket-token.response.dto';

@ApiTags('Auth')
@UserAuth()
@NoStore()
@Controller('auth')
export class AuthSessionController {
  constructor(private readonly commandBus: CommandBus, private readonly principal: PrincipalContext) {}

  @Post('socket-token')
  @Permissions(ServicePermission.support.read)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'AuthController_socketToken_v1', summary: 'Socket.IO 연결 티켓 발급' })
  @SwaggerApiResponse(SocketTokenResponseDto)
  async socketToken(): Promise<SocketTokenResponseDto> {
    const user = this.principal.ensureUser();
    return this.commandBus.execute<SocketTokenCommand, SocketTokenResponseDto>(new SocketTokenCommand(user.id, user.tokenFamilyId));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000, getTracker: createBodyIdentityRateLimitTracker(env.RATE_LIMIT_IDENTITY_KEY, 'login', 'email') }, anonymousClient: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'AuthController_login_v1', summary: '서비스 사용자 로그인 (Refresh Token + 초단기 JWT 발급)' })
  @SwaggerApiResponse(LoginResponseDto)
  async login(
    @Body() dto: LoginRequestDto,
  ): Promise<LoginResponseDto> {
    return this.commandBus.execute<LoginCommand, LoginResponseDto>(
      new LoginCommand(dto),
    );
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000, getTracker: createBodyIdentityRateLimitTracker(env.RATE_LIMIT_IDENTITY_KEY, 'refresh-session', 'refreshToken', (value) => value.trim()) }, anonymousClient: { limit: 10, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'AuthController_refresh_v1', summary: 'Refresh Token 기반 초단기 AccessToken 갱신 및 토큰 회전' })
  @SwaggerApiResponse(RefreshResponseDto)
  async refresh(
    @Body() dto: RefreshRequestDto,
    @Headers('x-anonymous-client-id') anonymousClient: string | undefined,
  ): Promise<RefreshResponseDto> {
    return this.commandBus.execute<RefreshCommand, RefreshResponseDto>(
      new RefreshCommand(dto, verifySignedAnonymousClientId(anonymousClient, env.BFF_CLIENT_ID_SECRET) ?? undefined),
    );
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000, getTracker: createBodyIdentityRateLimitTracker(env.RATE_LIMIT_IDENTITY_KEY, 'logout-session', 'refreshToken', (value) => value.trim()) }, anonymousClient: { limit: 10, ttl: 60_000 } })
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'AuthController_logout_v1', summary: '로그아웃 (Refresh Token 무효화)' })
  @SwaggerApiResponse(LogoutResponseDto)
  async logout(
    @Body() dto: LogoutRequestDto,
  ): Promise<LogoutResponseDto> {
    return this.commandBus.execute<LogoutCommand, LogoutResponseDto>(
      new LogoutCommand(dto),
    );
  }
}
