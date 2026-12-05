import { QueryRequestDtoFor } from '@pkg/server-core/http/dto/request';

import { WebhookDeliveryOutbox } from '~/core/database/entities/webhook-delivery-outbox.entity';

const GetFailedWebhookDeliveriesRequestDtoBase = QueryRequestDtoFor<WebhookDeliveryOutbox>()({
  sort: { fields: ['createdAt', 'id', 'attempts'], default: ['createdAt', 'id'] },
  page: { defaultLimit: 20 },
});

export class GetFailedWebhookDeliveriesRequestDto extends GetFailedWebhookDeliveriesRequestDtoBase {}
