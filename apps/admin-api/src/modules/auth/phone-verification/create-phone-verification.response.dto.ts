import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';

export class CreatePhoneVerificationResponseDto extends BaseDto {
  @ApiProperty({ type: String })
  identityVerificationId!: string;
}
