import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

@ApiSchema({ name: 'OAuthCallbackRequest' })
export class OAuthCallbackRequestDto extends BaseDto {
  @ApiProperty({ maxLength: 4_096 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4_096)
  code!: string;

  @ApiProperty({ maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  state!: string;
}
