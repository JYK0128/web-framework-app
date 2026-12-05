import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { AdminWebhookDeliveriesController } from '~/modules/webhook/admin-webhook-deliveries.controller';
import { GetFailedWebhookDeliveriesHandler } from '~/modules/webhook/get-failed-webhook-deliveries.handler';
import { RetryWebhookDeliveryHandler } from '~/modules/webhook/retry-webhook-delivery.handler';
import { SendWebhookHandler } from '~/modules/webhook/send-webhook.handler';
import { WebhookDeliveryScheduler } from '~/modules/webhook/webhook-delivery.scheduler';
import { WebhooksController } from '~/modules/webhook/webhooks.controller';

@Module({ imports: [CqrsModule], controllers: [AdminWebhookDeliveriesController, WebhooksController], providers: [GetFailedWebhookDeliveriesHandler, RetryWebhookDeliveryHandler, SendWebhookHandler, WebhookDeliveryScheduler] })
export class WebhooksModule {}
