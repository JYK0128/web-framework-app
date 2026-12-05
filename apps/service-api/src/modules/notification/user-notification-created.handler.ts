import { EventsHandler, type IEventHandler } from '@nestjs/cqrs';
import { BrokerConsumer, EVENT_BROKER } from '@pkg/server-core/event-broker';
import { UserNotificationCreatedEvent } from '@pkg/server-core/event-broker/events';

import { NotificationStreamService } from '~/modules/notification/notification-stream.service';

@EventsHandler(UserNotificationCreatedEvent)
@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: 'service-notifications' })
export class UserNotificationCreatedHandler implements IEventHandler<UserNotificationCreatedEvent> {
  constructor(
    private readonly notificationStream: NotificationStreamService,
  ) {}

  handle(event: UserNotificationCreatedEvent): Promise<number> {
    return this.notificationStream.publish(event);
  }
}
