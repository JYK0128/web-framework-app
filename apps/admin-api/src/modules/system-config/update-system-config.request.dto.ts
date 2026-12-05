import { ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { NotificationConfigDto } from '@pkg/server-core/notification/dto';
import { Type } from 'class-transformer';
import { IsObject, IsOptional, Validate, ValidateNested } from 'class-validator';

import { UpdateAdminEmailConfigRequestDto } from '~/modules/system-config/admin-email/update-admin-email-config.request.dto';
import { UpdateFaqAiSettingsDto } from '~/modules/system-config/faq-ai-settings.dto';
import { OAuthConfigDto } from '~/modules/system-config/oauth/oauth-config.dto';
import { OAuthConfigValidator } from '~/modules/system-config/oauth/oauth-config.validator';
import { UpdateWebhookConfigDto } from '~/modules/system-config/webhook/update-webhook-config.dto';

@ApiSchema({ name: 'UpdateSystemSettingsRequestDto' })
export class UpdateSystemConfigRequestDto extends BaseDto {
  @ApiPropertyOptional({ type: UpdateWebhookConfigDto }) @IsOptional() @ValidateNested() @Type(() => UpdateWebhookConfigDto) webhook?: UpdateWebhookConfigDto;
  @ApiPropertyOptional({ type: NotificationConfigDto }) @IsOptional() @ValidateNested() @Type(() => NotificationConfigDto) notification?: NotificationConfigDto;
  @ApiPropertyOptional({ type: OAuthConfigDto }) @IsOptional() @IsObject() @Validate(OAuthConfigValidator) oauth?: OAuthConfigDto;
  @ApiPropertyOptional({ type: UpdateAdminEmailConfigRequestDto }) @IsOptional() @ValidateNested() @Type(() => UpdateAdminEmailConfigRequestDto) adminEmail?: UpdateAdminEmailConfigRequestDto;
  @ApiPropertyOptional({ type: UpdateFaqAiSettingsDto }) @IsOptional() @ValidateNested() @Type(() => UpdateFaqAiSettingsDto) faqAi?: UpdateFaqAiSettingsDto;
}
