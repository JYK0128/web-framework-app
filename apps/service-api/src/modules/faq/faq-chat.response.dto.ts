import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { Type } from 'class-transformer';

import { FaqCategory } from '~/core/database/entities/faqs';

@ApiSchema({ name: 'FaqChatSource' })
export class FaqChatSourceDto extends BaseDto {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ enum: FaqCategory }) category!: FaqCategory;
  @ApiProperty({ type: String }) question!: string;
}

@ApiSchema({ name: 'FaqChatResponse' })
export class FaqChatResponseDto extends BaseDto {
  @ApiProperty({ type: String }) answer!: string;
  @ApiProperty({ type: [FaqChatSourceDto] })
  @Type(() => FaqChatSourceDto)
  sources!: FaqChatSourceDto[];

  @ApiProperty({ type: Boolean }) needsHumanSupport!: boolean;
}
