import { ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsOptional, IsString } from 'class-validator';

@ApiSchema({ name: 'LogoutRequest' })
export class LogoutRequestDto extends BaseDto {
  @ApiPropertyOptional({
    type: 'string',
    example: 'rt_123456789',
    description: '웹 브라우저 요청은 BFF가 암호화 세션에서 토큰을 읽어 body로 전달합니다. 모바일/외부 클라이언트는 직접 전달해야 합니다.',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;

  @ApiPropertyOptional({ type: 'string', description: 'BFF가 암호화 세션에서 전달하는 서명된 액세스 토큰입니다.' })
  @IsOptional()
  @IsString()
  accessToken?: string;
}
