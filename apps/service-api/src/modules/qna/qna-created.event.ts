import type { IEvent } from '@nestjs/cqrs';
import { QnaPriority } from '@pkg/shared/constants';

export class QnaCreatedEvent implements IEvent {
  static readonly brokerEventName = 'QnaCreatedEvent';

  constructor(
    public readonly qnaId: string,
    public readonly priority: QnaPriority,
  ) {}
}
