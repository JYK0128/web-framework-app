import { Query } from '@nestjs/cqrs';

import type { GetFailedWebhookDeliveriesRequestDto } from '~/modules/webhook/get-failed-webhook-deliveries.request.dto';
import type { GetFailedWebhookDeliveriesResponseDto } from '~/modules/webhook/get-failed-webhook-deliveries.response.dto';

export class GetFailedWebhookDeliveriesQuery extends Query<GetFailedWebhookDeliveriesResponseDto> {
  constructor(public readonly input: GetFailedWebhookDeliveriesRequestDto) { super(); }
}
