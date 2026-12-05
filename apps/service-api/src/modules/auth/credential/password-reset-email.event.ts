import type { IEvent } from '@nestjs/cqrs';

export class PasswordResetEmailEvent implements IEvent {
  static readonly brokerEventName = 'PasswordResetEmailEvent';

  constructor(public readonly challengeId: string) {}
}
