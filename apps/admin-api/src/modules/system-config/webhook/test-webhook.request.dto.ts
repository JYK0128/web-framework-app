import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsEnum, IsUrl, Validate } from 'class-validator';

import { WebhookType } from '~/modules/system-config/webhook/webhook-config.dto';
import { WebhookUrlValidator } from '~/modules/system-config/webhook/webhook-url.validator';

export class TestWebhookRequestDto extends BaseDto {
  @ApiProperty({ example: 'SLACK', enum: WebhookType, description: '웹훅 채널 종류' })
  @IsEnum(WebhookType)
  type!: WebhookType;

  @ApiProperty({ example: 'https://hooks.slack.com/services/...', description: '테스트 전송할 웹훅 URL' })
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @Validate(WebhookUrlValidator)
  webhookUrl!: string;
}
