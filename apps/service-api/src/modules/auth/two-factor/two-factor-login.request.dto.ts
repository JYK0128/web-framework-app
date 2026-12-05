import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsString, IsUUID, Length } from 'class-validator';

import { SECURITY_CONFIG } from '~/app.config';

export class TwoFactorLoginRequestDto extends BaseDto {
  @ApiProperty({ type: String, format: 'uuid', description: '비밀번호 확인 후 발급된 일회성 로그인 챌린지 토큰' })
  @IsString()
  @IsUUID('4')
  twoFactorChallengeToken!: string;

  @ApiProperty({ type: String, minLength: SECURITY_CONFIG.twoFactor.digits, maxLength: SECURITY_CONFIG.twoFactor.digits })
  @IsString()
  @Length(SECURITY_CONFIG.twoFactor.digits, SECURITY_CONFIG.twoFactor.digits)
  code!: string;
}
