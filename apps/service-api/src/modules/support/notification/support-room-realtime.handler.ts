import { Injectable } from '@nestjs/common';
import { EventsHandler, type IEventHandler } from '@nestjs/cqrs';
import { BrokerConsumer, EVENT_BROKER } from '@pkg/server-core/event-broker';
import { RealtimeService } from '@pkg/server-core/realtime';

import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';

@Injectable()
@EventsHandler(SupportRoomRealtimeEvent)
@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: 'service-realtime' })
export class SupportRoomRealtimeHandler implements IEventHandler<SupportRoomRealtimeEvent> {
  constructor(private readonly realtime: RealtimeService) {}

  handle(event: SupportRoomRealtimeEvent): Promise<void> {
    return this.realtime.emitSocket(
      { namespace: '/support', room: event.roomId },
      event.eventName,
      { roomId: event.roomId },
    );
  }
}
