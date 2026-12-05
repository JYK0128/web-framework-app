import { Injectable } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';

import { WebhookDeliveryOutbox } from '~/core/database/entities/webhook-delivery-outbox.entity';
import { GetFailedWebhookDeliveriesQuery } from '~/modules/webhook/get-failed-webhook-deliveries.query';
import { FailedWebhookDeliveryItemDto, GetFailedWebhookDeliveriesResponseDto } from '~/modules/webhook/get-failed-webhook-deliveries.response.dto';

@Injectable()
@QueryHandler(GetFailedWebhookDeliveriesQuery)
export class GetFailedWebhookDeliveriesHandler implements IQueryHandler<GetFailedWebhookDeliveriesQuery, GetFailedWebhookDeliveriesResponseDto> {
  constructor(private readonly em: AppEntityManager) {}

  async execute({ input }: GetFailedWebhookDeliveriesQuery): Promise<GetFailedWebhookDeliveriesResponseDto> {
    const { where, ...options } = input.toQuery();
    const result = await this.em.findByPage(WebhookDeliveryOutbox, { ...where, failedAt: { $ne: null } }, options);
    return GetFailedWebhookDeliveriesResponseDto.parse({
      ...result,
      items: result.items.map((delivery) => FailedWebhookDeliveryItemDto.parse({
        id: delivery.id,
        createdAt: delivery.createdAt,
        failedAt: delivery.failedAt,
        attempts: delivery.attempts,
        lastErrorType: delivery.lastErrorType,
        webhookPending: delivery.webhookSentAt === null,
        alertPending: delivery.alert !== null && delivery.alertPublishedAt === null,
      })),
    });
  }
}
