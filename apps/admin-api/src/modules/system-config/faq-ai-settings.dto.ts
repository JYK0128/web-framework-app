import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const CHAT_PROVIDERS = ['google', 'openai', 'anthropic'] as const;
const EMBEDDING_PROVIDERS = ['google', 'openai'] as const;

@ApiSchema({ name: 'FaqAiSettingsDto' })
export class FaqAiSettingsDto extends BaseDto {
  @ApiProperty({ enum: CHAT_PROVIDERS }) @IsIn(CHAT_PROVIDERS) chatProvider!: typeof CHAT_PROVIDERS[number];
  @ApiProperty({ minLength: 1, maxLength: 128 }) @IsString() @Matches(/\S/) @MaxLength(128) chatModel!: string;
  @ApiProperty({ enum: EMBEDDING_PROVIDERS }) @IsIn(EMBEDDING_PROVIDERS) embeddingProvider!: typeof EMBEDDING_PROVIDERS[number];
  @ApiProperty({ minLength: 1, maxLength: 128 }) @IsString() @Matches(/\S/) @MaxLength(128) embeddingModel!: string;
  @ApiProperty({ maxLength: 500 }) @IsString() @MaxLength(500) googleApiKey!: string;
  @ApiProperty({ maxLength: 500 }) @IsString() @MaxLength(500) openaiApiKey!: string;
  @ApiProperty({ maxLength: 500 }) @IsString() @MaxLength(500) anthropicApiKey!: string;
}

@ApiSchema({ name: 'UpdateFaqAiSettingsDto' })
export class UpdateFaqAiSettingsDto extends BaseDto {
  @ApiPropertyOptional({ enum: CHAT_PROVIDERS }) @IsOptional() @IsIn(CHAT_PROVIDERS) chatProvider?: typeof CHAT_PROVIDERS[number];
  @ApiPropertyOptional({ minLength: 1, maxLength: 128 }) @IsOptional() @IsString() @Matches(/\S/) @MaxLength(128) chatModel?: string;
  @ApiPropertyOptional({ enum: EMBEDDING_PROVIDERS }) @IsOptional() @IsIn(EMBEDDING_PROVIDERS) embeddingProvider?: typeof EMBEDDING_PROVIDERS[number];
  @ApiPropertyOptional({ minLength: 1, maxLength: 128 }) @IsOptional() @IsString() @Matches(/\S/) @MaxLength(128) embeddingModel?: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) googleApiKey?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) openaiApiKey?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) anthropicApiKey?: string | null;
}
