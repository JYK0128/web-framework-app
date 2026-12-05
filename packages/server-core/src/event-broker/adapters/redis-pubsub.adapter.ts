import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';
import { ApplicationError } from '@pkg/shared/common';
import { createClient, type RedisClientOptions } from 'redis';

import type { BrokerAdapter, BrokerListener } from '#event-broker/event-broker.interface';
import { getBrokerEventName } from '#event-broker/event-name';

export interface RedisPubSubAdapterOptions extends RedisClientOptions {
  topic: string
}

export const REDIS_PUBSUB_ADAPTER_OPTIONS = Symbol('REDIS_PUBSUB_ADAPTER_OPTIONS');

interface RedisSubscription {
  client: ReturnType<typeof createClient>
  listeners: Set<BrokerListener>
  ready: Promise<void>
}

@Injectable()
export class RedisPubSubAdapter implements BrokerAdapter, OnModuleInit, OnModuleDestroy {
  readonly name = 'redis-pubsub';

  private readonly logger = new Logger(RedisPubSubAdapter.name);
  private client: ReturnType<typeof createClient> | null = null;
  private readonly subscriptions = new Map<string, RedisSubscription>();

  constructor(
    @Inject(REDIS_PUBSUB_ADAPTER_OPTIONS)
    private readonly options: RedisPubSubAdapterOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.client?.isOpen) return;

    const client = createClient(this.options);
    client.on('error', (err) => {
      this.logger.error(`[Broker:redis-pubsub] Connection error. Type: ${errorType(err)}`);
    });

    try {
      await client.connect();
    }
    catch (error) {
      if (client.isOpen) {
        try {
          await client.quit();
        }
        catch (cleanupError) {
          this.logger.error(`[Broker:redis-pubsub] Failed to clean up after connection failure. Type: ${errorType(cleanupError)}`);
        }
      }
      throw error;
    }
    this.client = client;
    this.logger.log('[Broker:redis-pubsub] Connected successfully.');
  }

  async onModuleDestroy(): Promise<void> {
    const subscriptions = [...this.subscriptions.values()];
    this.subscriptions.clear();
    await Promise.all(subscriptions.map(async (subscription) => {
      try {
        await subscription.ready;
      }
      catch {
        return;
      }
      await this.closeSubscriber(subscription.client);
    }));
    if (!this.client?.isOpen) return;

    try {
      await this.client.quit();
      this.logger.log('[Broker:redis-pubsub] Connection closed gracefully.');
    }
    catch (err) {
      this.logger.error(`[Broker:redis-pubsub] Failed to disconnect gracefully. Type: ${errorType(err)}`);
    }
  }

  async publish<T extends IEvent>(event: T): Promise<void> {
    if (!this.client?.isOpen) {
      throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    }

    const eventName = getBrokerEventName(event);
    const channel = `${this.options.topic}:${eventName}`;
    const payload = JSON.stringify({
      eventName,
      payload: event,
      publishedAt: new Date().toISOString(),
    });

    this.logger.log(`[Broker:redis-pubsub] Publishing ${eventName} to ${channel}...`);
    await this.client.publish(channel, payload);
    this.logger.log(`[Broker:redis-pubsub] Published ${eventName} to ${channel} successfully.`);
  }

  async subscribe(eventName: string, listener: BrokerListener): Promise<() => Promise<void>> {
    if (!this.client?.isOpen) throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    const channel = `${this.options.topic}:${eventName}`;
    let subscription = this.subscriptions.get(channel);
    if (!subscription) {
      const client = this.client.duplicate();
      client.on('error', (error) => this.logger.error(`[Broker:redis-pubsub] Subscriber error. Type: ${errorType(error)}`));
      const created: RedisSubscription = { client, listeners: new Set(), ready: Promise.resolve() };
      this.subscriptions.set(channel, created);
      created.ready = (async () => {
        try {
          await client.connect();
          await client.subscribe(channel, async (raw) => {
            try {
              const message = JSON.parse(raw) as { eventName?: string, payload?: unknown };
              if (message.eventName !== eventName || message.payload === undefined) return;
              await Promise.all([...created.listeners].map(async (subscriber) => subscriber(message.payload)));
            }
            catch (error) {
              this.logger.warn(`[Broker:redis-pubsub] Event processing failed. Type: ${errorType(error)}`);
            }
          });
        }
        catch (error) {
          if (this.subscriptions.get(channel) === created) this.subscriptions.delete(channel);
          created.listeners.clear();
          await this.closeSubscriber(client);
          throw error;
        }
      })();
      subscription = created;
    }
    await subscription.ready;
    subscription.listeners.add(listener);
    const current = subscription;
    return async () => {
      current.listeners.delete(listener);
      if (current.listeners.size === 0 && this.subscriptions.get(channel) === current) {
        this.subscriptions.delete(channel);
        await this.closeSubscriber(current.client);
      }
    };
  }

  private async closeSubscriber(client: ReturnType<typeof createClient>): Promise<void> {
    if (!client.isOpen) {
      client.destroy();
      return;
    }
    try {
      await client.quit();
    }
    catch (error) {
      this.logger.error(`[Broker:redis-pubsub] Failed to close subscriber. Type: ${errorType(error)}`);
      client.destroy();
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
