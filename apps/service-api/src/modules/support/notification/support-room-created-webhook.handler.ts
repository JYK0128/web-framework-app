import { Injectable } from '@nestjs/common';
import { EventsHandler, type IEventHandler } from '@nestjs/cqrs';
import { BrokerConsumer, EVENT_BROKER } from '@pkg/server-core/event-broker';

import { InquiryWebhookService } from '~/modules/support/notification/inquiry-webhook.service';
import { SupportRoomCreatedEvent } from '~/modules/support/room/support-room-created.event';

@Injectable()
@EventsHandler(SupportRoomCreatedEvent)
@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: 'service-webhooks' })
export class SupportRoomCreatedWebhookHandler implements IEventHandler<SupportRoomCreatedEvent> {
  constructor(private readonly webhooks: InquiryWebhookService) {}

  async handle(event: SupportRoomCreatedEvent): Promise<void> {
    await this.webhooks.sendRoomCreatedWebhook(event.roomId);
  }
}
