import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type Type } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';
import type { AppEntityManager } from '@pkg/server-core/core/persistence';
import { EVENT_BROKER, EventBroker } from '@pkg/server-core/event-broker';
import { AdminQnaCreatedEvent, UserNotificationCreatedEvent } from '@pkg/server-core/event-broker/events';
import { z } from 'zod';

import { EventOutbox } from '~/core/database/entities/events/event-outbox.entity';
import { PasswordResetEmailEvent } from '~/modules/auth/credential/password-reset-email.event';
import { EmailVerificationEvent } from '~/modules/auth/email-verification/email-verification.event';
import { QnaCreatedEvent } from '~/modules/qna/qna-created.event';
import { SupportRoomCreatedEvent } from '~/modules/support/room/support-room-created.event';
import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';

type StoredEvent = AdminQnaCreatedEvent | EmailVerificationEvent | PasswordResetEmailEvent | QnaCreatedEvent | SupportRoomCreatedEvent | SupportRoomRealtimeEvent | UserNotificationCreatedEvent;

interface StoredEventType {
  eventName: string
  type: Type<IEvent>
  stream: 'local' | 'shared'
}

const EVENT_TYPES: StoredEventType[] = [
  { eventName: 'admin.qna.created', type: AdminQnaCreatedEvent, stream: 'shared' },
  { eventName: 'email.verification.requested', type: EmailVerificationEvent, stream: 'local' },
  { eventName: 'password.reset.requested', type: PasswordResetEmailEvent, stream: 'local' },
  { eventName: 'qna.created', type: QnaCreatedEvent, stream: 'local' },
  { eventName: 'support.room.created', type: SupportRoomCreatedEvent, stream: 'local' },
  { eventName: 'support.room.realtime', type: SupportRoomRealtimeEvent, stream: 'local' },
  { eventName: 'user.notification.created', type: UserNotificationCreatedEvent, stream: 'local' },
];
const EVENT_TYPES_BY_NAME = new Map(EVENT_TYPES.map((eventType) => [eventType.eventName, eventType]));

interface ClaimedEvent {
  id: string
  eventName: string
  payload: unknown
  attempts: number
}

const BATCH_SIZE = 20;
const CLAIM_LEASE_SECONDS = 300;
const OUTBOX_RETENTION_DAYS = 14;

@Injectable()
export class EventOutboxService {
  private readonly logger = new Logger(EventOutboxService.name);

  constructor(
    @Inject(EVENT_BROKER.REDIS_STREAMS) private readonly localBroker: EventBroker,
    @Inject(EVENT_BROKER.REDIS_SHARED_STREAMS) private readonly sharedBroker: EventBroker,
  ) {}

  enqueue(em: AppEntityManager, event: StoredEvent): void {
    const eventType = EVENT_TYPES.find(({ type }) => event instanceof type);
    if (!eventType) throw new TypeError('Unsupported outbox event instance');
    const payload: unknown = JSON.parse(JSON.stringify(event));
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError(`Outbox event payload must be an object: ${eventType.eventName}`);
    }
    em.persist(em.create(EventOutbox, {
      eventName: eventType.eventName,
      payload: payload as Record<string, unknown>,
    }));
  }

  async dispatchPending(em: AppEntityManager): Promise<void> {
    const lockToken = randomUUID();
    const rows = await em.execute<ClaimedEvent[]>(`
      with candidates as (
        select "id"
        from "event_outbox"
        where "deletedAt" is null
          and "publishedAt" is null
          and "availableAt" <= now()
          and ("lockedUntil" is null or "lockedUntil" <= now())
        order by "createdAt" asc, "id" asc
        limit ?
        for update skip locked
      )
      update "event_outbox" as outbox
      set "lockToken" = ?, "lockedUntil" = now() + (? * interval '1 second')
      from candidates
      where outbox."id" = candidates."id" and outbox."deletedAt" is null
      returning outbox."id", outbox."eventName", outbox."payload", outbox."attempts"
    `, [BATCH_SIZE, lockToken, CLAIM_LEASE_SECONDS], 'all');

    await Promise.all(rows.map((row) => this.publishClaimed(em.fork(), row, lockToken)));
  }

  async dispatchPendingSafely(em: AppEntityManager): Promise<void> {
    try {
      await this.dispatchPending(em);
    }
    catch (error) {
      this.logger.error(`Event outbox dispatch failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }

  async prunePublished(em: AppEntityManager): Promise<void> {
    await em.execute(`
      delete from "event_outbox"
      where "deletedAt" is not null
         or "publishedAt" < now() - (? * interval '1 day')
    `, [OUTBOX_RETENTION_DAYS], 'run');
  }

  private async publishClaimed(em: AppEntityManager, row: ClaimedEvent, lockToken: string): Promise<void> {
    try {
      const eventType = EVENT_TYPES_BY_NAME.get(row.eventName);
      if (!eventType) throw new TypeError(`Unsupported outbox event type: ${row.eventName}`);
      const payload = z.record(z.string(), z.unknown()).parse(row.payload);
      const event = Object.setPrototypeOf(payload, eventType.type.prototype as object) as IEvent;
      const broker = eventType.stream === 'shared' ? this.sharedBroker : this.localBroker;
      await broker.publish(event);
      await em.execute(`
        update "event_outbox"
        set "publishedAt" = now(), "lockToken" = null, "lockedUntil" = null, "lastErrorType" = null
        where "id" = ? and "lockToken" = ? and "publishedAt" is null and "deletedAt" is null
      `, [row.id, lockToken], 'run');
    }
    catch (error) {
      const errorType = (error instanceof Error ? error.name : 'UnknownError').slice(0, 100);
      try {
        await em.execute(`
          update "event_outbox"
          set "attempts" = "attempts" + 1,
              "lastFailedAt" = now(),
              "availableAt" = now() + (least(3600, power(2, least("attempts", 12))) * interval '1 second'),
              "lockToken" = null,
              "lockedUntil" = null,
              "lastErrorType" = ?
          where "id" = ? and "lockToken" = ? and "publishedAt" is null and "deletedAt" is null
        `, [errorType, row.id, lockToken], 'run');
      }
      catch (stateError) {
        this.logger.error(`Failed to update outbox retry state. Outbox ID: ${row.id}, Event: ${row.eventName}, Error type: ${stateError instanceof Error ? stateError.name : 'UnknownError'}`);
      }
      this.logger.error(`Outbox event publication failed; retry scheduled. Outbox ID: ${row.id}, Event: ${row.eventName}, Attempt: ${row.attempts + 1}, Error type: ${errorType}`);
    }
  }
}
