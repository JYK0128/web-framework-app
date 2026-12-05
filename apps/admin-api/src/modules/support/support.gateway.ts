import { RequestContext } from '@mikro-orm/core';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { Permissions, UserAuth } from '@pkg/server-core/http/decorators';
import { InternalClient } from '@pkg/server-core/http/internal-client';
import { RealtimeService } from '@pkg/server-core/realtime';
import { AdminPermission } from '@pkg/shared';
import type { Namespace, Socket } from 'socket.io';

@WebSocketGateway({ namespace: '/support', path: '/api/v1/socket.io', cors: { origin: false } })
export class SupportGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly pendingAuthenticationTimers = new WeakMap<Socket, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly realtime: RealtimeService,
    private readonly em: AppEntityManager,
    private readonly internalClient: InternalClient,
  ) {}

  afterInit(server: Namespace): void {
    this.realtime.registerSocketNamespace('/support', server);
  }

  handleConnection(socket: Socket): void {
    const timer = setTimeout(() => {
      const data = socket.data as { principal?: unknown };
      if (!data.principal) socket.disconnect(true);
    }, 15_000);
    timer.unref();
    this.pendingAuthenticationTimers.set(socket, timer);
  }

  handleDisconnect(socket: Socket): void {
    const timer = this.pendingAuthenticationTimers.get(socket);
    if (timer) clearTimeout(timer);
    this.pendingAuthenticationTimers.delete(socket);
  }

  @SubscribeMessage('support.join')
  @UserAuth()
  @Permissions(AdminPermission.support.read)
  async join(@ConnectedSocket() socket: Socket, @MessageBody() body: { roomId?: string }) {
    const authenticationTimer = this.pendingAuthenticationTimers.get(socket);
    if (authenticationTimer) clearTimeout(authenticationTimer);
    this.pendingAuthenticationTimers.delete(socket);
    if (typeof body?.roomId !== 'string' || !body.roomId) return null;
    return RequestContext.create(this.em, async () => {
      await this.internalClient.fetch(`/internal/support/rooms/${encodeURIComponent(body.roomId!)}`);
      await socket.join(body.roomId!);
      return body.roomId;
    });
  }
}
