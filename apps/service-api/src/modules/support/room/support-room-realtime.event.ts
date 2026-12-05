import type { IEvent } from '@nestjs/cqrs';

export type SupportRoomRealtimeEventName = 'support.message.created' | 'support.room.status.changed';

export class SupportRoomRealtimeEvent implements IEvent {
  static readonly brokerEventName = 'SupportRoomRealtimeEvent';

  constructor(
    public readonly roomId: string,
    public readonly eventName: SupportRoomRealtimeEventName,
  ) {}
}
