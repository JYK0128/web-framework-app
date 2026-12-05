import { randomUUID } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger, type MessageEvent, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';
import { createClient } from 'redis';
import { Observable, Subject, type Subscription } from 'rxjs';

import type { SSEEvent } from '#realtime/adapters/sse.interface';
import { REALTIME_MODULE_OPTIONS, type RealtimeModuleOptions } from '#realtime/realtime.interface';

interface DistributedSSEMessage {
  origin: string
  topic: string
  event: SSEEvent
}

interface SSETopic {
  subject: Subject<MessageEvent>
  subscriberCount: number
  sourceSubscription?: Subscription
}

@Injectable()
export class SSEAdapter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SSEAdapter.name);
  private readonly topics = new Map<string, SSETopic>();
  private readonly instanceId = randomUUID();
  private publisher: ReturnType<typeof createClient> | null = null;
  private subscriber: ReturnType<typeof createClient> | null = null;
  private channel = 'realtime:sse';

  constructor(@Optional() @Inject(REALTIME_MODULE_OPTIONS) private readonly options?: RealtimeModuleOptions) {}

  async onModuleInit(): Promise<void> {
    const configuredRedis = this.options?.sse?.redis;
    if (!configuredRedis) return;
    const { key, ...redisOptions } = configuredRedis;
    this.channel = key ?? this.channel;

    const publisher = createClient(redisOptions);
    const subscriber = publisher.duplicate();
    publisher.on('error', (error: unknown) => this.logger.error(`SSE Redis publisher error. Type: ${errorType(error)}`));
    subscriber.on('error', (error: unknown) => this.logger.error(`SSE Redis subscriber error. Type: ${errorType(error)}`));
    try {
      const connections = await Promise.allSettled([publisher.connect(), subscriber.connect()]);
      const failure = connections.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failure) throw failure.reason;
      await subscriber.subscribe(this.channel, (payload) => this.receiveDistributed(payload));
      this.publisher = publisher;
      this.subscriber = subscriber;
    }
    catch (error) {
      await this.closeRedisClients(publisher, subscriber);
      throw error;
    }
  }

  stream(topic: string): Observable<MessageEvent> {
    return this.createStream(topic);
  }

  bridge<TData extends string | object>(topic: string, source: Observable<SSEEvent<TData>>): Observable<MessageEvent> {
    return this.createStream(topic, source);
  }

  private createStream(topic: string, source?: Observable<SSEEvent<string | object>>): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      const topicState = this.getOrCreateTopic(topic);
      topicState.subscriberCount += 1;

      const eventSubscription = topicState.subject.subscribe(subscriber);
      this.connectSource(topic, topicState, source);

      return () => {
        eventSubscription.unsubscribe();
        this.releaseTopic(topic, topicState);
      };
    });
  }

  async publish<TData extends string | object>(topic: string, event: SSEEvent<TData>): Promise<number> {
    await this.publishDistributed(topic, event);
    const topicState = this.topics.get(topic);
    topicState?.subject.next(event);
    return topicState?.subscriberCount ?? 0;
  }

  async broadcast<TData extends string | object>(event: SSEEvent<TData>): Promise<number> {
    await this.publishDistributed('*', event);
    let subscriberCount = 0;

    for (const topicState of this.topics.values()) {
      topicState.subject.next(event);
      subscriberCount += topicState.subscriberCount;
    }

    return subscriberCount;
  }

  async onModuleDestroy(): Promise<void> {
    for (const topicState of this.topics.values()) {
      topicState.sourceSubscription?.unsubscribe();
      topicState.subject.complete();
    }
    this.topics.clear();
    const publisher = this.publisher;
    const subscriber = this.subscriber;
    this.publisher = null;
    this.subscriber = null;
    if (publisher && subscriber) await this.closeRedisClients(publisher, subscriber);
  }

  private async publishDistributed(topic: string, event: SSEEvent): Promise<void> {
    if (!this.options?.sse?.redis) return;
    if (!this.publisher?.isReady) {
      throw new ApplicationError({ code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    }
    const message = JSON.stringify({ origin: this.instanceId, topic, event } satisfies DistributedSSEMessage);
    if (!message) return;
    try {
      await this.publisher.publish(this.channel, message);
    }
    catch (error) {
      this.logger.error(`Failed to publish SSE event to Redis. Type: ${errorType(error)}`);
      throw ApplicationError.from(error, { code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    }
  }

  private async closeRedisClients(publisher: ReturnType<typeof createClient>, subscriber: ReturnType<typeof createClient>): Promise<void> {
    const results = await Promise.allSettled([
      publisher.isOpen ? publisher.quit() : Promise.resolve(),
      subscriber.isOpen ? subscriber.quit() : Promise.resolve(),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') this.logger.error(`Failed to close SSE Redis connection. Type: ${errorType(result.reason)}`);
    }
  }

  private receiveDistributed(payload: string): void {
    let value: unknown;
    try {
      value = JSON.parse(payload);
    }
    catch (error) {
      this.logger.error(`Ignoring malformed SSE Redis message. Type: ${errorType(error)}`);
      return;
    }

    if (!isDistributedSSEMessage(value) || value.origin === this.instanceId) return;
    const message = value;
    if (message.topic === '*') {
      for (const topicState of this.topics.values()) topicState.subject.next(message.event);
      return;
    }
    this.topics.get(message.topic)?.subject.next(message.event);
  }

  private getOrCreateTopic(topic: string): SSETopic {
    const existingTopic = this.topics.get(topic);
    if (existingTopic) return existingTopic;

    const newTopic: SSETopic = {
      subject: new Subject<MessageEvent>(),
      subscriberCount: 0,
    };
    this.topics.set(topic, newTopic);
    return newTopic;
  }

  /**
   * source Observable을 topic Subject에 연결한다.
   * - source가 없으면 아무것도 하지 않는다 (stream() 전용 topic).
   * - 이미 source가 연결된 topic에 새 source가 전달되면 무시하고 경고를 남긴다.
   *   하나의 topic에 복수의 producer를 허용하지 않는 것이 의도된 설계다.
   * - source가 error/complete로 종료되면 topic을 Map에서 제거해 재구독이 가능하도록 한다.
   */
  private connectSource(topic: string, topicState: SSETopic, source?: Observable<SSEEvent<string | object>>): void {
    if (!source) return;

    if (topicState.sourceSubscription) {
      this.logger.warn(`Topic "${topic}" already has a connected source. The new source will be ignored.`);
      return;
    }

    topicState.sourceSubscription = source.subscribe({
      next: (event) => topicState.subject.next(event),
      error: (error: unknown) => {
        topicState.subject.error(error);
        this.topics.delete(topic);
      },
      complete: () => {
        topicState.subject.complete();
        this.topics.delete(topic);
      },
    });
  }

  private releaseTopic(topic: string, topicState: SSETopic): void {
    topicState.subscriberCount = Math.max(0, topicState.subscriberCount - 1);
    if (topicState.subscriberCount === 0 && this.topics.get(topic) === topicState) {
      topicState.sourceSubscription?.unsubscribe();
      topicState.subject.complete();
      this.topics.delete(topic);
    }
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function isDistributedSSEMessage(value: unknown): value is DistributedSSEMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  if (typeof message.origin !== 'string' || !message.origin
    || typeof message.topic !== 'string' || !message.topic
    || typeof message.event !== 'object' || message.event === null || Array.isArray(message.event)) return false;
  const event = message.event as Record<string, unknown>;
  return 'data' in event
    && (typeof event.data === 'string' || (typeof event.data === 'object' && event.data !== null))
    && (event.id === undefined || typeof event.id === 'string')
    && (event.type === undefined || typeof event.type === 'string')
    && (event.retry === undefined || (typeof event.retry === 'number' && Number.isFinite(event.retry) && event.retry >= 0));
}
