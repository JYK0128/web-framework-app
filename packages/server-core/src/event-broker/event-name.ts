import type { Type } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';

export interface BrokerEventType<T extends IEvent = IEvent> extends Type<T> {
  /** Durable wire identity. Keep this value unchanged when renaming the class. */
  readonly brokerEventName?: string
}

export function getBrokerEventName(event: IEvent | BrokerEventType, allowClassNameFallback = false): string {
  const eventType = (typeof event === 'function' ? event : event.constructor) as BrokerEventType;
  const eventName = eventType.brokerEventName;
  if (typeof eventName === 'string' && eventName.trim()) return eventName;
  if (allowClassNameFallback && eventType.name) return eventType.name;
  throw new TypeError(`Broker event type must declare a stable brokerEventName: ${eventType.name || 'AnonymousEvent'}`);
}
