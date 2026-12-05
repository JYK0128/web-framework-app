import { type DynamicModule, HttpStatus, Module, type Provider } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { CqrsModule } from '@nestjs/cqrs';
import { ApplicationError } from '@pkg/shared/common';

import { InMemoryAdapter } from './adapters/in-memory.adapter';
import { KAFKA_ADAPTER_OPTIONS, KafkaAdapter } from './adapters/kafka.adapter';
import { RABBITMQ_ADAPTER_OPTIONS, RabbitMQAdapter } from './adapters/rabbitmq.adapter';
import { REDIS_PUBSUB_ADAPTER_OPTIONS, RedisPubSubAdapter } from './adapters/redis-pubsub.adapter';
import { REDIS_STREAMS_ADAPTER_OPTIONS, RedisStreamsAdapter, type RedisStreamsAdapterOptions } from './adapters/redis-streams.adapter';
import { BrokerEventHandlers } from './broker-event-handlers.service';
import { type BrokerAdapter, EVENT_BROKER, type EventBrokerModuleOptions } from './event-broker.interface';
import { EventBroker } from './event-broker.service';

const REDIS_SHARED_STREAMS_ADAPTER_OPTIONS = Symbol('REDIS_SHARED_STREAMS_ADAPTER_OPTIONS');
const REDIS_SHARED_STREAMS_ADAPTER = Symbol('REDIS_SHARED_STREAMS_ADAPTER');

interface AdapterRegistration {
  name: string
  adapter: typeof InMemoryAdapter
    | typeof RedisPubSubAdapter
    | typeof RedisStreamsAdapter
    | typeof KafkaAdapter
    | typeof RabbitMQAdapter
  token: symbol
  adapterToken?: symbol
}

@Module({})
export class EventBrokerModule {
  static forRoot(options: EventBrokerModuleOptions = {}): DynamicModule {
    const registrations = getRegistrations(options);
    const defaultName = options.defaultAdapter ?? 'in-memory';
    const defaultRegistration = registrations.find(({ name }) => name === defaultName);
    if (!defaultRegistration) throw new ApplicationError({ code: 'INTERNAL_SERVER_ERROR', status: HttpStatus.INTERNAL_SERVER_ERROR });
    return {
      module: EventBrokerModule,
      global: true,
      imports: [CqrsModule, DiscoveryModule],
      providers: [
        BrokerEventHandlers,
        ...getAdapterProviders(registrations, options),
        ...getOptionsProviders(options),
        ...getBrokerProviders(registrations),
        { provide: EventBroker, useExisting: defaultRegistration.token },
      ],
      exports: [EventBroker, ...registrations.map(({ token }) => token)],
    };
  }
}

function getRegistrations(options: EventBrokerModuleOptions): AdapterRegistration[] {
  return [
    { name: 'in-memory', adapter: InMemoryAdapter, token: EVENT_BROKER.IN_MEMORY },
    ...(options.redisPubSub ? [{ name: 'redis-pubsub', adapter: RedisPubSubAdapter, token: EVENT_BROKER.REDIS_PUBSUB }] : []),
    ...(options.redisStreams ? [{ name: 'redis-streams', adapter: RedisStreamsAdapter, token: EVENT_BROKER.REDIS_STREAMS }] : []),
    ...(options.redisSharedStreams ? [{ name: 'redis-streams', adapter: RedisStreamsAdapter, token: EVENT_BROKER.REDIS_SHARED_STREAMS, adapterToken: REDIS_SHARED_STREAMS_ADAPTER }] : []),
    ...(options.kafka ? [{ name: 'kafka', adapter: KafkaAdapter, token: EVENT_BROKER.KAFKA }] : []),
    ...(options.rabbitmq ? [{ name: 'rabbitmq', adapter: RabbitMQAdapter, token: EVENT_BROKER.RABBITMQ }] : []),
  ];
}

function getAdapterProviders(registrations: AdapterRegistration[], options: EventBrokerModuleOptions): Provider[] {
  return [
    ...registrations.filter(({ adapterToken }) => !adapterToken).map(({ adapter }) => adapter),
    ...(options.redisSharedStreams
      ? [{
        provide: REDIS_SHARED_STREAMS_ADAPTER,
        useFactory: (adapterOptions: RedisStreamsAdapterOptions) => new RedisStreamsAdapter(adapterOptions),
        inject: [REDIS_SHARED_STREAMS_ADAPTER_OPTIONS],
      }]
      : []),
  ];
}

function getOptionsProviders(options: EventBrokerModuleOptions): Provider[] {
  return [
    ...(options.redisPubSub ? [{ provide: REDIS_PUBSUB_ADAPTER_OPTIONS, useValue: options.redisPubSub }] : []),
    ...(options.redisStreams ? [{ provide: REDIS_STREAMS_ADAPTER_OPTIONS, useValue: options.redisStreams }] : []),
    ...(options.redisSharedStreams ? [{ provide: REDIS_SHARED_STREAMS_ADAPTER_OPTIONS, useValue: options.redisSharedStreams }] : []),
    ...(options.kafka ? [{ provide: KAFKA_ADAPTER_OPTIONS, useValue: options.kafka }] : []),
    ...(options.rabbitmq ? [{ provide: RABBITMQ_ADAPTER_OPTIONS, useValue: options.rabbitmq }] : []),
  ];
}

function getBrokerProviders(registrations: AdapterRegistration[]): Provider[] {
  return registrations.map(({ adapter, adapterToken, token }) => ({
    provide: token,
    useFactory: (instance: BrokerAdapter) => new EventBroker(instance),
    inject: [adapterToken ?? adapter],
  }));
}
