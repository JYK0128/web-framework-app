import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';

@ApiSchema({ name: 'OAuthCallbackResponse' })
export class OAuthCallbackResponseDto extends BaseDto {
  @ApiProperty({ type: Boolean, description: 'OAuth 로그인 후 2단계 인증이 필요한지 여부' })
  requiresTwoFactor!: boolean;

  @ApiPropertyOptional({ description: '2단계 인증을 완료할 때 사용할 일회성 챌린지' })
  twoFactorChallengeToken?: string;

  @ApiPropertyOptional({ description: '2단계 인증 챌린지 만료 시간(초)' })
  challengeTtlSeconds?: number;

  @ApiPropertyOptional()
  accessToken?: string;

  @ApiPropertyOptional()
  refreshToken?: string;

  @ApiProperty({ description: '로그인 후 이동할 같은 출처의 경로' })
  returnTo!: string;
}
