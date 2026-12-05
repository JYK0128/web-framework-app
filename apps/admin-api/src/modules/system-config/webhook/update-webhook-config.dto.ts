import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsOptional, IsUrl, Validate } from 'class-validator';

import { WebhookConfigDto } from '~/modules/system-config/webhook/webhook-config.dto';
import { WebhookUrlValidator } from '~/modules/system-config/webhook/webhook-url.validator';

export class UpdateWebhookConfigDto extends OmitType(WebhookConfigDto, ['webhookUrl'] as const) {
  @ApiPropertyOptional({ example: 'https://hooks.slack.com/services/...', description: '선택한 제공사의 HTTPS 웹훅 URL. 생략하면 기존 값 유지' })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @Validate(WebhookUrlValidator)
  webhookUrl?: string;
}
