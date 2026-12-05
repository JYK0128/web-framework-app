import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsString, IsUUID, Matches } from 'class-validator';

@ApiSchema({ name: 'VerifyPasswordResetDto' })
export class VerifyPasswordResetRequestDto extends BaseDto {
  @ApiProperty({ type: String, format: 'uuid', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' })
  @IsUUID('4')
  challengeId!: string;

  @ApiProperty({ type: String, minLength: 43, maxLength: 43, pattern: '^[A-Za-z0-9_-]{43}$' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/u)
  token!: string;
}
