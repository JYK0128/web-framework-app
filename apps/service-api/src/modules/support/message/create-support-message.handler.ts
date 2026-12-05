import { HttpStatus } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { UserNotificationCreatedEvent } from '@pkg/server-core/event-broker/events';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { SupportMessage, SupportMessageSenderType, SupportRoom, SupportRoomStatus } from '~/core/database/entities/support';
import { EventOutboxService } from '~/core/event-outbox.service';
import { CreateSupportMessageCommand } from '~/modules/support/message/create-support-message.command';
import { CreateSupportMessageResponseDto } from '~/modules/support/message/create-support-message.response.dto';
import { SupportMessageItemDto } from '~/modules/support/message/support-message-item.dto';
import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';
import { findSupportRoom } from '~/modules/support/room/support-rooms.helpers';

@CommandHandler(CreateSupportMessageCommand)
export class CreateSupportMessageHandler implements ICommandHandler<CreateSupportMessageCommand, CreateSupportMessageResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly outbox: EventOutboxService) {}
  async execute({ input }: CreateSupportMessageCommand): Promise<CreateSupportMessageResponseDto> {
    const roomId = input.roomId;
    const result = await this.em.transactional(async (em) => {
      const room = await findSupportRoom(em, this.principal, roomId, false, true);
      this.ensureOpen(room);
      const message = this.createMessage(em, room, input.dto.content, SupportMessageSenderType.AGENT);
      room.status = SupportRoomStatus.IN_PROGRESS;
      await em.flush();
      const user = room.user;
      const userId = typeof user === 'string' ? user : user.id;
      const messageDto = SupportMessageItemDto.parseEntity(message);
      this.outbox.enqueue(em, new UserNotificationCreatedEvent(userId, {
        id: messageDto.id,
        kind: 'support.reply',
        roomId: room.id,
        message: messageDto.content,
        createdAt: messageDto.createdAt.toISOString(),
      }));
      this.outbox.enqueue(em, new SupportRoomRealtimeEvent(room.id, 'support.message.created'));
      return { roomId: room.id, message: messageDto };
    });

    await this.outbox.dispatchPendingSafely(this.em.fork());
    return result.message;
  }

  private createMessage(em: AppEntityManager, room: SupportRoom, content: string, senderType: SupportMessageSenderType, senderUser?: string): SupportMessage {
    const message = em.create(SupportMessage, {
      room: room.id,
      senderUser: senderUser ?? null,
      senderType,
      content: content.trim(),
    });
    room.lastMessageAt = new Date();
    em.persist(message);
    return message;
  }

  private ensureOpen(room: SupportRoom): void {
    if (room.status === SupportRoomStatus.CLOSED) throw new ApplicationError({ code: 'SUPPORT_ROOM_CLOSED', status: HttpStatus.CONFLICT });
  }
}
