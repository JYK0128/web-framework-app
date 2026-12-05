import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { NotificationConfigDto } from '@pkg/server-core/notification/dto';
import { Type } from 'class-transformer';
import { ValidateNested } from 'class-validator';

import { AdminEmailConfigResponseDto } from '~/modules/system-config/admin-email/admin-email-config.response.dto';
import { FaqAiSettingsDto } from '~/modules/system-config/faq-ai-settings.dto';
import { OAuthConfigDto } from '~/modules/system-config/oauth/oauth-config.dto';
import { AdminWebhookConfigResponseDto } from '~/modules/system-config/webhook/admin-webhook-config.response.dto';

export class GetSystemConfigResponseDto extends BaseDto {
  @ApiProperty({ type: AdminWebhookConfigResponseDto })
  @ValidateNested()
  @Type(() => AdminWebhookConfigResponseDto)
  webhook!: AdminWebhookConfigResponseDto;

  @ApiProperty({ type: NotificationConfigDto })
  @ValidateNested()
  @Type(() => NotificationConfigDto)
  notification!: NotificationConfigDto;

  @ApiProperty({ type: OAuthConfigDto })
  @ValidateNested()
  @Type(() => OAuthConfigDto)
  oauth!: OAuthConfigDto;

  @ApiProperty({ type: AdminEmailConfigResponseDto })
  @ValidateNested()
  @Type(() => AdminEmailConfigResponseDto)
  adminEmail!: AdminEmailConfigResponseDto;

  @ApiProperty({ type: FaqAiSettingsDto })
  @ValidateNested()
  @Type(() => FaqAiSettingsDto)
  faqAi!: FaqAiSettingsDto;
}
