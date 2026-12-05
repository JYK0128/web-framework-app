import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsNotEmpty, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

import { FaqCategory } from '~/core/database/entities/faqs';

@ApiSchema({ name: 'CreateFaqRequest' })
export class CreateFaqRequestDto {
  @ApiProperty({ enum: FaqCategory }) @IsEnum(FaqCategory) category!: FaqCategory;
  @ApiProperty({ type: String, maxLength: 255 }) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(255) question!: string;
  @ApiProperty({ type: String, maxLength: 10_000 }) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(10_000) answer!: string;
  @ApiProperty({ type: Number, minimum: 0, maximum: 999999 }) @IsInt() @Min(0) @Max(999999) sortOrder = 0;
  @ApiProperty({ type: Boolean, default: true }) @IsBoolean() isPublished = true;
}
