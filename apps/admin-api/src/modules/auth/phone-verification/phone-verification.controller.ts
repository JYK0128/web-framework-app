import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { NoStore, SkipPasswordExpiry, SkipPhoneVerification, SkipTwoFactorSetup, SwaggerApiResponse, UserAuth } from '@pkg/server-core/http/decorators';

import { CreatePhoneVerificationCommand } from '~/modules/auth/phone-verification/create-phone-verification.command';
import { CreatePhoneVerificationRequestDto } from '~/modules/auth/phone-verification/create-phone-verification.request.dto';
import { CreatePhoneVerificationResponseDto } from '~/modules/auth/phone-verification/create-phone-verification.response.dto';
import { VerifyPhoneNumberCommand } from '~/modules/auth/phone-verification/verify-phone-number.command';
import { VerifyPhoneNumberRequestDto } from '~/modules/auth/phone-verification/verify-phone-number.request.dto';
import { VerifyPhoneNumberResponseDto } from '~/modules/auth/phone-verification/verify-phone-number.response.dto';

@ApiTags('Auth')
@UserAuth()
@NoStore()
@Controller('auth')
export class AuthPhoneVerificationController {
  constructor(private readonly commandBus: CommandBus) {}

  @Post('phone/verification')
  @HttpCode(HttpStatus.OK)
  @SkipPasswordExpiry()
  @SkipPhoneVerification()
  @SkipTwoFactorSetup()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ operationId: 'AuthController_createPhoneVerificationV1', summary: '현재 계정에 본인확인 ID 발급' })
  @SwaggerApiResponse(CreatePhoneVerificationResponseDto)
  createPhoneVerification(@Body() dto: CreatePhoneVerificationRequestDto): Promise<CreatePhoneVerificationResponseDto> {
    return this.commandBus.execute(new CreatePhoneVerificationCommand(dto));
  }

  @Post('phone/verify')
  @SkipPasswordExpiry()
  @HttpCode(HttpStatus.OK)
  @SkipTwoFactorSetup()
  @SkipPhoneVerification()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ operationId: 'AuthController_verifyPhoneNumber_v1', summary: 'PortOne 본인인증 결과 검증 및 관리자 계정에 반영' })
  @SwaggerApiResponse(VerifyPhoneNumberResponseDto)
  verifyPhoneNumber(@Body() dto: VerifyPhoneNumberRequestDto): Promise<VerifyPhoneNumberResponseDto> {
    return this.commandBus.execute(new VerifyPhoneNumberCommand(dto));
  }
}
