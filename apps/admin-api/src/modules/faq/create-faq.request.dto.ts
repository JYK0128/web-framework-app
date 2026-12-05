import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsBoolean, IsInt, IsNotEmpty, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

@ApiSchema({ name: 'CreateFaqRequest' })
export class CreateFaqRequestDto extends BaseDto {
  @ApiProperty({ type: String }) @IsString() @IsNotEmpty() category!: string;
  @ApiProperty({ type: String, maxLength: 255 }) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(255) question!: string;
  @ApiProperty({ type: String, maxLength: 10_000 }) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(10_000) answer!: string;
  @ApiProperty({ type: Number, minimum: 0, maximum: 999999 }) @IsInt() @Min(0) @Max(999999) sortOrder = 0;
  @ApiProperty({ type: Boolean, default: true }) @IsBoolean() isPublished = true;
}
