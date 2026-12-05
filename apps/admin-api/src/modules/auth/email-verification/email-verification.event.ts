import type { IEvent } from '@nestjs/cqrs';

export class EmailVerificationEvent implements IEvent {
  static readonly brokerEventName = 'EmailVerificationEvent';

  constructor(
    public readonly challengeId: string,
    public readonly ttlMinutes: number,
  ) {}
}
