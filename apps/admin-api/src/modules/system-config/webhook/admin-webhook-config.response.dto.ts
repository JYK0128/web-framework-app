import { HttpStatus } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsBoolean, IsEnum, IsInt, Max, Min } from 'class-validator';

import { WebhookConfigDto, WebhookType } from '~/modules/system-config/webhook/webhook-config.dto';

export class AdminWebhookConfigResponseDto extends BaseDto {
  protected static override readonly validationError = {
    code: 'VALIDATION_ERROR',
    status: HttpStatus.SERVICE_UNAVAILABLE,
  };

  @ApiProperty({ example: 10, description: '동일 문의 미응답 알림 재발송 간격 (분)' })
  @IsInt()
  @Min(1)
  @Max(1440)
  cooldownMinutes!: number;

  @ApiProperty({ example: true, description: '알림 연동 활성화 여부' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ example: 'SLACK', enum: WebhookType, description: '웹훅 전송 채널 종류' })
  @IsEnum(WebhookType)
  type!: WebhookType;

  static parseConfig(value: unknown): AdminWebhookConfigResponseDto {
    const config = WebhookConfigDto.parse(value).validate();
    return this.parse({
      cooldownMinutes: config.cooldownMinutes,
      enabled: config.enabled,
      type: config.type,
    }).validate();
  }
}
