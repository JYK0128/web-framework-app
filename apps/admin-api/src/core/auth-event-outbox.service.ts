import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type Type } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { EVENT_BROKER, EventBroker } from '@pkg/server-core/event-broker';
import { z } from '@pkg/shared/common';

import { AuthEventOutbox } from '~/core/database/entities/auth-event-outbox.entity';
import { PasswordResetEmailEvent } from '~/modules/auth/credential/password-reset-email.event';
import { EmailVerificationEvent } from '~/modules/auth/email-verification/email-verification.event';

type StoredEvent = EmailVerificationEvent | PasswordResetEmailEvent;
interface StoredEventType { eventName: string, type: Type<IEvent> }
interface ClaimedEvent { id: string, eventName: string, payload: unknown, attempts: number }

const EVENT_TYPES: StoredEventType[] = [
  { eventName: EmailVerificationEvent.brokerEventName, type: EmailVerificationEvent },
  { eventName: PasswordResetEmailEvent.brokerEventName, type: PasswordResetEmailEvent },
];
const EVENT_TYPES_BY_NAME = new Map(EVENT_TYPES.map((eventType) => [eventType.eventName, eventType]));
const BATCH_SIZE = 20;
const CLAIM_LEASE_SECONDS = 300;
const OUTBOX_RETENTION_DAYS = 14;

@Injectable()
export class AuthEventOutboxService {
  private readonly logger = new Logger(AuthEventOutboxService.name);

  constructor(@Inject(EVENT_BROKER.REDIS_STREAMS) private readonly broker: EventBroker) {}

  enqueue(em: AppEntityManager, event: StoredEvent): void {
    const eventType = EVENT_TYPES.find(({ type }) => event instanceof type);
    if (!eventType) throw new TypeError('Unsupported auth outbox event instance');
    const payload: unknown = JSON.parse(JSON.stringify(event));
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError(`Auth outbox event payload must be an object: ${eventType.eventName}`);
    }
    em.persist(em.create(AuthEventOutbox, { eventName: eventType.eventName, payload: payload as Record<string, unknown> }));
  }

  async dispatchPending(em: AppEntityManager): Promise<void> {
    const lockToken = randomUUID();
    const rows = await em.execute<ClaimedEvent[]>(`
      with candidates as (
        select "id" from "auth_event_outbox"
        where "publishedAt" is null and "availableAt" <= now()
          and ("lockedUntil" is null or "lockedUntil" <= now())
        order by "createdAt" asc, "id" asc
        limit ? for update skip locked
      )
      update "auth_event_outbox" as outbox
      set "lockToken" = ?, "lockedUntil" = now() + (? * interval '1 second')
      from candidates where outbox."id" = candidates."id"
      returning outbox."id", outbox."eventName", outbox."payload", outbox."attempts"
    `, [BATCH_SIZE, lockToken, CLAIM_LEASE_SECONDS], 'all');

    await Promise.all(rows.map((row) => this.publishClaimed(em.fork(), row, lockToken)));
  }

  async dispatchPendingSafely(em: AppEntityManager): Promise<void> {
    try {
      await this.dispatchPending(em);
    }
    catch (error) {
      this.logger.error(`Auth event outbox dispatch failed. Error type: ${errorType(error)}`);
    }
  }

  async prunePublished(em: AppEntityManager): Promise<void> {
    await em.execute(`
      delete from "auth_event_outbox"
      where "publishedAt" < now() - (? * interval '1 day')
    `, [OUTBOX_RETENTION_DAYS], 'run');
  }

  private async publishClaimed(em: AppEntityManager, row: ClaimedEvent, lockToken: string): Promise<void> {
    try {
      const eventType = EVENT_TYPES_BY_NAME.get(row.eventName);
      if (!eventType) throw new TypeError(`Unsupported auth outbox event type: ${row.eventName}`);
      const payload = z.record(z.string(), z.unknown()).parse(row.payload);
      await this.broker.publish(Object.setPrototypeOf(payload, eventType.type.prototype as object) as IEvent);
      await em.execute(`
        update "auth_event_outbox"
        set "publishedAt" = now(), "lockToken" = null, "lockedUntil" = null, "lastErrorType" = null
        where "id" = ? and "lockToken" = ? and "publishedAt" is null
      `, [row.id, lockToken], 'run');
    }
    catch (error) {
      const errorName = errorType(error).slice(0, 100);
      try {
        await em.execute(`
          update "auth_event_outbox"
          set "attempts" = "attempts" + 1,
              "lastFailedAt" = now(),
              "availableAt" = now() + (least(3600, power(2, least("attempts", 12))) * interval '1 second'),
              "lockToken" = null, "lockedUntil" = null, "lastErrorType" = ?
          where "id" = ? and "lockToken" = ? and "publishedAt" is null
        `, [errorName, row.id, lockToken], 'run');
      }
      catch (stateError) {
        this.logger.error(`Failed to update auth outbox retry state. Event ID: ${row.id}, Error type: ${errorType(stateError)}`);
      }
      this.logger.error(`Auth outbox publication failed; retry scheduled. Event ID: ${row.id}, Event: ${row.eventName}, Attempt: ${row.attempts + 1}, Error type: ${errorName}`);
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
