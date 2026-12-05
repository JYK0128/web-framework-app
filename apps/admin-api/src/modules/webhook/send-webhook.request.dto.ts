import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested } from 'class-validator';

export class SupportUnansweredAlertDto extends BaseDto {
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{1,128}$/)
  roomId!: string;

  @IsInt()
  @Min(0)
  elapsedMinutes!: number;
}

export class SendWebhookRequestDto extends BaseDto {
  @ApiProperty({ maxLength: 255 })
  @IsString()
  @MaxLength(255)
  title!: string;

  @ApiProperty({ maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
  text!: string;

  @ApiPropertyOptional({ description: '서비스 측 문의 이벤트 재전달 중복 방지 키' })
  @IsOptional()
  @IsString()
  @Matches(/^(support-unanswered|support-room-created|qna-created):[a-zA-Z0-9_-]{1,128}$/)
  cooldownKey?: string;

  @ApiPropertyOptional({ description: '미응답 상담 SSE 알림 정보' })
  @IsOptional()
  @ValidateNested()
  @Type(() => SupportUnansweredAlertDto)
  alert?: SupportUnansweredAlertDto;
}
