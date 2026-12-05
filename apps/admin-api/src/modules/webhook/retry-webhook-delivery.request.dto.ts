import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsUUID } from 'class-validator';

export class RetryWebhookDeliveryRequestDto extends BaseDto {
  @IsUUID()
  deliveryId!: string;
}
