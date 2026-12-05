import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { PageResponseDto } from '@pkg/server-core/http/dto/response';
import { Type } from 'class-transformer';

export class FailedWebhookDeliveryItemDto extends BaseDto {
  @ApiProperty() id!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() failedAt!: Date;
  @ApiProperty() attempts!: number;
  @ApiProperty({ type: String, nullable: true }) lastErrorType!: string | null;
  @ApiProperty() webhookPending!: boolean;
  @ApiProperty() alertPending!: boolean;
}

export class GetFailedWebhookDeliveriesResponseDto extends PageResponseDto<FailedWebhookDeliveryItemDto> {
  @ApiProperty({ type: [FailedWebhookDeliveryItemDto] })
  @Type(() => FailedWebhookDeliveryItemDto)
  override items!: FailedWebhookDeliveryItemDto[];
}
