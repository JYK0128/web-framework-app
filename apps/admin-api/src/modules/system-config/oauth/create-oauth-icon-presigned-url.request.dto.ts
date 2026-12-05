import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsIn, IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from 'class-validator';

import { SECURITY_CONFIG } from '~/app.config';

export class CreateOAuthIconPresignedUrlRequestDto extends BaseDto {
  @ApiProperty({ example: 'google.png', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename!: string;

  @ApiProperty({ enum: ['image/png', 'image/jpeg', 'image/webp'], example: 'image/png' })
  @IsString()
  @IsIn(['image/png', 'image/jpeg', 'image/webp'])
  contentType!: 'image/png' | 'image/jpeg' | 'image/webp';

  @ApiProperty({ example: 102400, maximum: SECURITY_CONFIG.integrations.oauthIconMaxSizeBytes })
  @IsInt()
  @Min(1)
  @Max(SECURITY_CONFIG.integrations.oauthIconMaxSizeBytes)
  fileSize!: number;
}
