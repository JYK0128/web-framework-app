import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { NoStore, Permissions, Public, SwaggerApiResponse, UserAuth } from '@pkg/server-core/http/decorators';
import { createAnonymousClientRateLimitTracker, createBodyIdentityRateLimitTracker } from '@pkg/server-core/http/rate-limit-tracker';
import { ServicePermission } from '@pkg/shared';
import { normalizePhoneNumber } from '@pkg/shared/common';

import { env } from '~/env';
import { FindIdQuery } from '~/modules/auth/account/find-id.query';
import { FindIdRequestDto } from '~/modules/auth/account/find-id.request.dto';
import { FindIdResponseDto } from '~/modules/auth/account/find-id.response.dto';
import { RegisterCommand } from '~/modules/auth/account/register.command';
import { RegisterRequestDto } from '~/modules/auth/account/register.request.dto';
import { RegisterResponseDto } from '~/modules/auth/account/register.response.dto';
import { UnregisterCommand } from '~/modules/auth/account/unregister.command';
import { UnregisterRequestDto } from '~/modules/auth/account/unregister.request.dto';
import { UnregisterResponseDto } from '~/modules/auth/account/unregister.response.dto';

@ApiTags('Auth')
@UserAuth()
@NoStore()
@Controller('auth')
export class AuthAccountController {
  constructor(private readonly commandBus: CommandBus, private readonly queryBus: QueryBus) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000, getTracker: createAnonymousClientRateLimitTracker(env.BFF_CLIENT_ID_SECRET) }, anonymousClient: { limit: 5, ttl: 60_000 } })
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ operationId: 'AuthController_register_v1', summary: '서비스 사용자 회원가입 ((app.config.ts 정책 적용))' })
  @SwaggerApiResponse(RegisterResponseDto, HttpStatus.CREATED)
  register(@Body() dto: RegisterRequestDto): Promise<RegisterResponseDto> {
    return this.commandBus.execute(new RegisterCommand(dto));
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000, getTracker: createBodyIdentityRateLimitTracker(env.RATE_LIMIT_IDENTITY_KEY, 'account-find', 'phoneNumber', normalizePhoneNumber) }, anonymousClient: { limit: 5, ttl: 60_000 } })
  @Post('account/find')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'AuthController_findId_v1', summary: '서비스 사용자 계정 찾기' })
  @SwaggerApiResponse(FindIdResponseDto)
  findId(@Body() dto: FindIdRequestDto): Promise<FindIdResponseDto> {
    return this.queryBus.execute(new FindIdQuery(dto));
  }

  @Post('unregister')
  @Permissions(ServicePermission.account.delete)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'AuthController_unregister_v1', summary: '서비스 사용자 계정 탈퇴 (정책 설정 적용)' })
  @SwaggerApiResponse(UnregisterResponseDto)
  unregister(): Promise<UnregisterResponseDto> {
    return this.commandBus.execute(new UnregisterCommand(new UnregisterRequestDto()));
  }
}
