import { Command } from '@nestjs/cqrs';

import type { RetryWebhookDeliveryRequestDto } from '~/modules/webhook/retry-webhook-delivery.request.dto';
import type { RetryWebhookDeliveryResponseDto } from '~/modules/webhook/retry-webhook-delivery.response.dto';

export class RetryWebhookDeliveryCommand extends Command<RetryWebhookDeliveryResponseDto> {
  constructor(public readonly input: RetryWebhookDeliveryRequestDto) { super(); }
}
