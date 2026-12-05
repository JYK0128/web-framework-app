import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';
import { ApplicationError } from '@pkg/shared/common';
import { type ChannelModel, type ConfirmChannel, connect, type Message } from 'amqplib';

import type { BrokerAdapter, BrokerConsumerOptions, BrokerListener } from '#event-broker/event-broker.interface';
import { getBrokerEventName } from '#event-broker/event-name';

export interface RabbitMQAdapterOptions {
  url: string
  exchange?: string
  durable?: boolean
}

export const RABBITMQ_ADAPTER_OPTIONS = Symbol('RABBITMQ_ADAPTER_OPTIONS');
const MAX_DELIVERY_ATTEMPTS = 10;
const RETRY_DELAY_MILLISECONDS = 1_000;

@Injectable()
export class RabbitMQAdapter implements BrokerAdapter, OnModuleInit, OnModuleDestroy {
  readonly name = 'rabbitmq';
  private readonly logger = new Logger(RabbitMQAdapter.name);
  private connection?: ChannelModel;
  private publisher?: ConfirmChannel;
  private readonly subscriptions = new Set<ConfirmChannel>();

  constructor(@Inject(RABBITMQ_ADAPTER_OPTIONS) private readonly options: RabbitMQAdapterOptions) {}

  async onModuleInit(): Promise<void> {
    const connection = await connect(this.options.url);
    this.connection = connection;
    connection.on('error', (error: Error) => this.logger.error(`RabbitMQ connection error. Type: ${error.name}`));
    let publisher: ConfirmChannel | undefined;
    try {
      publisher = await connection.createConfirmChannel();
      publisher.on('error', (error: Error) => this.logger.error(`RabbitMQ publisher error. Type: ${error.name}`));
      await publisher.assertExchange(this.options.exchange ?? 'events', 'topic', { durable: this.options.durable ?? true });
      this.publisher = publisher;
    }
    catch (error) {
      await closeQuietly(publisher, (cleanupError) => this.logger.error(`RabbitMQ publisher cleanup failed. Type: ${errorType(cleanupError)}`));
      await closeQuietly(connection, (cleanupError) => this.logger.error(`RabbitMQ connection cleanup failed. Type: ${errorType(cleanupError)}`));
      this.publisher = undefined;
      this.connection = undefined;
      throw error;
    }
  }

  async publish<T extends IEvent>(event: T): Promise<void> {
    const publisher = this.publisher;
    if (!publisher) throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    const eventName = getBrokerEventName(event);
    await new Promise<void>((resolve, reject) => {
      publisher.publish(this.options.exchange ?? 'events', eventName, Buffer.from(JSON.stringify(event)), { persistent: this.options.durable ?? true, contentType: 'application/json' }, (error: unknown) => {
        if (error) reject(ApplicationError.from(error, { code: 'INTERNAL_SERVICE_CALL_FAILED', status: HttpStatus.BAD_GATEWAY }));
        else resolve();
      });
    });
  }

  async subscribe(eventName: string, listener: BrokerListener, options?: BrokerConsumerOptions): Promise<() => Promise<void>> {
    if (!options?.group) throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    if (!this.connection) throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    const channel = await this.connection.createConfirmChannel();
    channel.on('error', (error: Error) => this.logger.error(`RabbitMQ channel error. Type: ${error.name}`));
    this.subscriptions.add(channel);
    const queueName = `${options.group}.${eventName}`;
    const retryQueueName = `${queueName}.retry`;
    const deadLetterQueueName = `${queueName}.dead-letter`;
    try {
      const durable = this.options.durable ?? true;
      const queue = await channel.assertQueue(queueName, { durable });
      await channel.assertQueue(retryQueueName, {
        durable,
        arguments: { 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': queueName },
      });
      await channel.assertQueue(deadLetterQueueName, { durable });
      await channel.bindQueue(queue.queue, this.options.exchange ?? 'events', eventName);
      await channel.prefetch(1);
      await channel.consume(queue.queue, (message) => {
        if (!message) return;
        void (async () => {
          try {
            const payload: unknown = JSON.parse(message.content.toString());
            await listener(payload);
            channel.ack(message);
          }
          catch (error) {
            await this.handleFailedDelivery(channel, message, retryQueueName, deadLetterQueueName, eventName, error, durable);
          }
        })().catch((error: unknown) => this.logger.error(`RabbitMQ acknowledgement failed. Type: ${errorType(error)}`));
      }, { noAck: false });
    }
    catch (error) {
      this.subscriptions.delete(channel);
      try {
        await channel.close();
      }
      catch (cleanupError) {
        this.logger.error(`RabbitMQ channel cleanup failed. Type: ${cleanupError instanceof Error ? cleanupError.name : 'UnknownError'}`);
      }
      throw error;
    }
    return async () => {
      if (this.subscriptions.delete(channel)) await channel.close();
    };
  }

  async onModuleDestroy(): Promise<void> {
    const channels = [...this.subscriptions];
    this.subscriptions.clear();
    const results = await Promise.allSettled(channels.map((channel) => channel.close()));
    for (const result of results) {
      if (result.status === 'rejected') this.logger.error(`RabbitMQ subscriber cleanup failed. Type: ${errorType(result.reason)}`);
    }
    const publisher = this.publisher;
    const connection = this.connection;
    this.publisher = undefined;
    this.connection = undefined;
    await closeQuietly(publisher, (error) => this.logger.error(`RabbitMQ publisher cleanup failed. Type: ${errorType(error)}`));
    await closeQuietly(connection, (error) => this.logger.error(`RabbitMQ connection cleanup failed. Type: ${errorType(error)}`));
  }

  private async handleFailedDelivery(
    channel: ConfirmChannel,
    message: Message,
    retryQueueName: string,
    deadLetterQueueName: string,
    eventName: string,
    error: unknown,
    durable: boolean,
  ): Promise<void> {
    const messageHeaders = getMessageHeaders(message.properties.headers);
    const previousAttempts = Number(messageHeaders['x-broker-delivery-attempt'] ?? 0);
    const attempts = Number.isSafeInteger(previousAttempts) && previousAttempts >= 0 ? previousAttempts + 1 : 1;
    const deadLettered = attempts >= MAX_DELIVERY_ATTEMPTS;
    const headers = {
      ...messageHeaders,
      'x-broker-delivery-attempt': attempts,
      ...(deadLettered ? { 'x-broker-error-type': errorType(error) } : {}),
    };
    const properties = {
      contentType: 'application/json',
      headers,
      persistent: durable,
      ...(deadLettered ? {} : { expiration: String(RETRY_DELAY_MILLISECONDS) }),
    };

    try {
      channel.sendToQueue(deadLettered ? deadLetterQueueName : retryQueueName, message.content, properties);
      await channel.waitForConfirms();
      channel.ack(message);
      if (deadLettered) {
        this.logger.error(`RabbitMQ event moved to dead letter after ${attempts} deliveries. Event: ${eventName}, Error type: ${errorType(error)}`);
      }
      else {
        this.logger.warn(`RabbitMQ event scheduled for retry ${attempts}/${MAX_DELIVERY_ATTEMPTS - 1}. Event: ${eventName}, Error type: ${errorType(error)}`);
      }
    }
    catch (publishError) {
      this.logger.error(`RabbitMQ retry publish failed; original message remains queued. Event: ${eventName}, Error type: ${errorType(publishError)}`);
      channel.nack(message, false, true);
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function getMessageHeaders(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

async function closeQuietly(resource: { close: () => Promise<unknown> } | undefined, onError: (error: unknown) => void): Promise<void> {
  if (!resource) return;
  try {
    await resource.close();
  }
  catch (error) {
    onError(error);
  }
}
