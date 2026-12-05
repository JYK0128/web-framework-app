import { RequestContext } from '@mikro-orm/core';
import { HttpStatus } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { UserAuth } from '@pkg/server-core/http/decorators';
import { RealtimeService } from '@pkg/server-core/realtime';
import { ApplicationError } from '@pkg/shared/common';
import type { Namespace, Socket } from 'socket.io';

import { GetUserSupportRoomQuery } from '~/modules/support/room/get-user-support-room.query';

@WebSocketGateway({ namespace: '/support', path: '/api/v1/socket.io', cors: { origin: false } })
export class SupportGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly pendingAuthenticationTimers = new WeakMap<Socket, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly realtime: RealtimeService,
    private readonly em: AppEntityManager,
    private readonly queryBus: QueryBus,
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
  async join(@ConnectedSocket() socket: Socket, @MessageBody() body: { roomId?: string }) {
    const authenticationTimer = this.pendingAuthenticationTimers.get(socket);
    if (authenticationTimer) clearTimeout(authenticationTimer);
    this.pendingAuthenticationTimers.delete(socket);
    if (typeof body?.roomId !== 'string' || !body.roomId) return null;
    const roomId = body.roomId;
    return RequestContext.create(this.em, async () => {
      const socketData = socket.data as unknown as { principal?: { type: string, id: string } };
      const principal = socketData.principal;
      if (!principal || principal.type !== 'user') throw new ApplicationError({ code: 'AUTHENTICATION_REQUIRED', status: HttpStatus.UNAUTHORIZED });
      const room = await this.queryBus.execute(new GetUserSupportRoomQuery({ roomId, userId: principal.id }));
      await socket.join(room.id);
      return room.id;
    });
  }
}
