import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { IEvent } from '@nestjs/cqrs';
import { ApplicationError } from '@pkg/shared/common';
import { type Consumer, Kafka, type Producer, type SASLOptions } from 'kafkajs';

import type { BrokerAdapter, BrokerConsumerOptions, BrokerListener } from '#event-broker/event-broker.interface';
import { getBrokerEventName } from '#event-broker/event-name';

export interface KafkaAdapterOptions {
  brokers: string[]
  clientId?: string
  topic?: string
  ssl?: boolean
  sasl?: SASLOptions
}

export const KAFKA_ADAPTER_OPTIONS = Symbol('KAFKA_ADAPTER_OPTIONS');

@Injectable()
export class KafkaAdapter implements BrokerAdapter, OnModuleInit, OnModuleDestroy {
  readonly name = 'kafka';
  private readonly logger = new Logger(KafkaAdapter.name);
  private kafka?: Kafka;
  private producer?: Producer;
  private readonly consumers = new Set<Consumer>();

  constructor(@Inject(KAFKA_ADAPTER_OPTIONS) private readonly options: KafkaAdapterOptions) {}

  async onModuleInit(): Promise<void> {
    this.kafka = new Kafka({ ...this.options, clientId: this.options.clientId ?? 'events' });
    const producer = this.kafka.producer();
    try {
      await producer.connect();
      this.producer = producer;
    }
    catch (error) {
      try {
        await producer.disconnect();
      }
      catch (cleanupError) {
        this.logger.error(`Kafka producer cleanup failed after connection failure. Type: ${errorType(cleanupError)}`);
      }
      this.kafka = undefined;
      throw error;
    }
  }

  async publish<T extends IEvent>(event: T): Promise<void> {
    if (!this.producer) throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    await this.producer.send({ topic: `${this.options.topic ?? 'events'}.${getBrokerEventName(event)}`, acks: -1, messages: [{ value: JSON.stringify(event) }] });
  }

  async subscribe(eventName: string, listener: BrokerListener, options?: BrokerConsumerOptions): Promise<() => Promise<void>> {
    if (!options?.group) throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    if (!this.kafka) throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    const consumer = this.kafka.consumer({ groupId: `${options.group}.${eventName}` });
    this.consumers.add(consumer);
    try {
      await consumer.connect();
      await consumer.subscribe({ topic: `${this.options.topic ?? 'events'}.${eventName}`, fromBeginning: true });
      await consumer.run({
        autoCommit: false,
        eachMessage: async (context) => {
          const { topic, partition, message } = context;
          if (!message.value) throw new ApplicationError({ code: 'INTERNAL_SERVER_ERROR', status: HttpStatus.INTERNAL_SERVER_ERROR });
          const payload: unknown = JSON.parse(message.value.toString());
          await listener(payload);
          await context.heartbeat();
          await consumer.commitOffsets([{ topic, partition, offset: (BigInt(message.offset) + 1n).toString() }]);
        },
      });
    }
    catch (error) {
      this.consumers.delete(consumer);
      try {
        await consumer.disconnect();
      }
      catch (cleanupError) {
        this.logger.error(`Kafka consumer cleanup failed. Type: ${cleanupError instanceof Error ? cleanupError.name : 'UnknownError'}`);
      }
      throw error;
    }
    return async () => {
      if (this.consumers.delete(consumer)) await consumer.disconnect();
    };
  }

  async onModuleDestroy(): Promise<void> {
    const consumers = [...this.consumers];
    this.consumers.clear();
    const results = await Promise.allSettled(consumers.map((consumer) => consumer.disconnect()));
    for (const result of results) {
      if (result.status === 'rejected') this.logger.error(`Kafka consumer cleanup failed. Type: ${errorType(result.reason)}`);
    }
    const producer = this.producer;
    this.producer = undefined;
    this.kafka = undefined;
    try {
      await producer?.disconnect();
    }
    catch (error) {
      this.logger.error(`Kafka producer cleanup failed. Type: ${errorType(error)}`);
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
