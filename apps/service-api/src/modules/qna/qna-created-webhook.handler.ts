import { Injectable } from '@nestjs/common';
import { EventsHandler, type IEventHandler } from '@nestjs/cqrs';
import { BrokerConsumer, EVENT_BROKER } from '@pkg/server-core/event-broker';

import { QnaCreatedEvent } from '~/modules/qna/qna-created.event';
import { InquiryWebhookService } from '~/modules/support/notification/inquiry-webhook.service';

@Injectable()
@EventsHandler(QnaCreatedEvent)
@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: 'service-webhooks' })
export class QnaCreatedWebhookHandler implements IEventHandler<QnaCreatedEvent> {
  constructor(private readonly webhooks: InquiryWebhookService) {}

  async handle(event: QnaCreatedEvent): Promise<void> {
    await this.webhooks.sendQnaCreatedWebhook(event.qnaId, event.priority);
  }
}
