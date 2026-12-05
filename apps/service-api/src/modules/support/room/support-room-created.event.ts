import type { IEvent } from '@nestjs/cqrs';

export class SupportRoomCreatedEvent implements IEvent {
  static readonly brokerEventName = 'SupportRoomCreatedEvent';

  constructor(public readonly roomId: string) {}
}
