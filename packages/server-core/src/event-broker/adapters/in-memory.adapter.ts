import { Injectable } from '@nestjs/common';
import { EventBus, type IEvent } from '@nestjs/cqrs';

import type { BrokerAdapter, BrokerListener } from '#event-broker/event-broker.interface';
import { getBrokerEventName } from '#event-broker/event-name';

@Injectable()
export class InMemoryAdapter implements BrokerAdapter {
  readonly name = 'in-memory';
  private readonly listeners = new Map<string, Set<BrokerListener>>();

  constructor(private readonly eventBus: EventBus) {}

  async publish<T extends IEvent>(event: T): Promise<void> {
    this.eventBus.publish(event);
    await Promise.all([...(this.listeners.get(getBrokerEventName(event, true)) ?? [])].map(async (listener) => listener(event)));
  }

  async subscribe(eventName: string, listener: BrokerListener): Promise<() => Promise<void>> {
    const listeners = this.listeners.get(eventName) ?? new Set<BrokerListener>();
    listeners.add(listener);
    this.listeners.set(eventName, listeners);
    return async () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(eventName);
    };
  }
}
