import http from 'node:http';

import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { Server, type ServerOptions } from 'socket.io';

import { REALTIME_MODULE_OPTIONS, type RealtimeModuleOptions, type SocketClientPolicy, type SocketTarget } from '#realtime/realtime.interface';

interface RealtimeSocket<TData> {
  data: TData
  disconnect(close?: boolean): void
  emit(event: string, payload: unknown): void
}

interface RealtimeNamespace {
  fetchSockets(): Promise<RealtimeSocket<unknown>[]>
  in(room: string): RealtimeNamespace
  emit(event: string, payload: unknown): void
}

function isRealtimeNamespace(value: unknown): value is RealtimeNamespace {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as RealtimeNamespace).fetchSockets === 'function'
    && typeof (value as RealtimeNamespace).in === 'function'
  );
}

@Injectable()
export class SocketIoAdapter extends IoAdapter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocketIoAdapter.name);
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;
  private pubClient: ReturnType<typeof createClient> | null = null;
  private subClient: ReturnType<typeof createClient> | null = null;
  private readonly namespaces = new Map<string, RealtimeNamespace>();

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    @Inject(REALTIME_MODULE_OPTIONS)
    private readonly options: RealtimeModuleOptions,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.initialize();
  }

  async initialize(): Promise<this> {
    if (this.adapterConstructor) return this;
    if (!this.options.socketIo?.redis) {
      return this;
    }

    const { key, ...redisOptions } = this.options.socketIo.redis;
    const pubClient = createClient(redisOptions);
    const subClient = pubClient.duplicate();
    this.registerRedisClientErrors(pubClient, subClient);
    await this.connectRedisClients(pubClient, subClient);

    this.pubClient = pubClient;
    this.subClient = subClient;
    this.adapterConstructor = createAdapter(pubClient, subClient, { key });
    this.logger.log('Socket.IO Redis adapter connected successfully.');
    return this;
  }

  async onModuleDestroy(): Promise<void> {
    this.namespaces.clear();
    if (this.pubClient && this.subClient) await this.closeRedisClients(this.pubClient, this.subClient);
    this.logger.log('Socket.IO Redis adapter disconnected gracefully.');
  }

  private registerRedisClientErrors(pubClient: ReturnType<typeof createClient>, subClient: ReturnType<typeof createClient>): void {
    pubClient.on('error', (error) => {
      this.logger.error(`[Socket.IO] Redis publisher error. Type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    });
    subClient.on('error', (error) => {
      this.logger.error(`[Socket.IO] Redis subscriber error. Type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    });
  }

  private async connectRedisClients(pubClient: ReturnType<typeof createClient>, subClient: ReturnType<typeof createClient>): Promise<void> {
    const results = await Promise.allSettled([pubClient.connect(), subClient.connect()]);
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) {
      await this.closeRedisClients(pubClient, subClient);
      throw failure.reason;
    }
  }

  private async closeRedisClients(pubClient: ReturnType<typeof createClient>, subClient: ReturnType<typeof createClient>): Promise<void> {
    const results = await Promise.allSettled([
      pubClient.isOpen ? pubClient.quit() : Promise.resolve(),
      subClient.isOpen ? subClient.quit() : Promise.resolve(),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(`Failed to close Socket.IO Redis connection. Type: ${result.reason instanceof Error ? result.reason.name : 'UnknownError'}`);
      }
    }
  }

  registerNamespace(namespace: string, server: unknown): void {
    if (this.namespaces.has(namespace)) {
      this.logger.warn(`Namespace "${namespace}" is already registered. Skipping.`);
      return;
    }
    if (!isRealtimeNamespace(server)) {
      this.logger.error(`registerNamespace: invalid server object for namespace "${namespace}". Skipping.`);
      return;
    }
    this.namespaces.set(namespace, server);
  }

  async emit<TData>(
    target: SocketTarget,
    event: string,
    payload: unknown,
    policy?: SocketClientPolicy<TData>,
  ): Promise<void> {
    if (!policy?.filter && !policy?.isActive) {
      const namespace = this.namespaces.get(target.namespace);
      if (!namespace) return;
      const targetNamespace = target.room ? namespace.in(target.room) : namespace;
      targetNamespace.emit(event, payload);
      return;
    }

    const sockets = await this.getSockets<TData>(target);

    for (const socket of sockets) {
      if (policy?.filter && !policy.filter(socket.data)) continue;
      if (policy?.isActive && !(await policy.isActive(socket.data))) continue;

      socket.emit(event, payload);
    }
  }

  async hasConnection<TData>(target: SocketTarget, policy?: SocketClientPolicy<TData>): Promise<boolean> {
    const sockets = await this.getSockets<TData>(target);

    for (const socket of sockets) {
      if (policy?.filter && !policy.filter(socket.data)) continue;
      if (policy?.isActive && !(await policy.isActive(socket.data))) continue;
      return true;
    }

    return false;
  }

  override createIOServer(_port: number, options?: ServerOptions): Server {
    const httpServer = this.httpAdapterHost.httpAdapter.getHttpServer() as http.Server;
    const server = new Server(httpServer, options);

    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }

    return server;
  }

  private async getSockets<TData>(target: SocketTarget): Promise<RealtimeSocket<TData>[]> {
    const namespace = this.namespaces.get(target.namespace);
    if (!namespace) return [];

    const targetNamespace = target.room ? namespace.in(target.room) : namespace;
    return await targetNamespace.fetchSockets() as RealtimeSocket<TData>[];
  }
}
