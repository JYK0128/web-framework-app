import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { NotificationConfigDto } from '@pkg/server-core/notification/dto';
import { Type } from 'class-transformer';
import { ValidateNested } from 'class-validator';

import { AdminEmailConfigResponseDto } from '~/modules/system-config/admin-email/admin-email-config.response.dto';
import { OAuthConfigDto } from '~/modules/system-config/oauth/oauth-config.dto';
import { WebhookConfigDto } from '~/modules/system-config/webhook/webhook-config.dto';

export class GetSystemConfigResponseDto extends BaseDto {
  @ApiProperty({ type: WebhookConfigDto })
  @ValidateNested()
  @Type(() => WebhookConfigDto)
  webhook!: WebhookConfigDto;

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

  @ApiProperty({ type: Object })
  faqAi!: Record<string, unknown>;
}
