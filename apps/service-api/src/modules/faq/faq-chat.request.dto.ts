import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

@ApiSchema({ name: 'FaqChatRequest' })
export class FaqChatRequestDto extends BaseDto {
  @ApiProperty({ type: String, maxLength: 1_000 })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(1_000)
  question!: string;
}
