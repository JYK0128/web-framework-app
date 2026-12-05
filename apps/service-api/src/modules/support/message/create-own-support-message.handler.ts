import { HttpStatus } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';
import { isWithinOperatingHours } from '@pkg/shared/policy';

import { SupportMessage, SupportMessageSenderType, SupportRoom, SupportRoomStatus } from '~/core/database/entities/support';
import { EventOutboxService } from '~/core/event-outbox.service';
import { CreateOwnSupportMessageCommand } from '~/modules/support/message/create-own-support-message.command';
import { CreateSupportMessageResponseDto } from '~/modules/support/message/create-support-message.response.dto';
import { SupportMessageItemDto } from '~/modules/support/message/support-message-item.dto';
import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';
import { findSupportRoom } from '~/modules/support/room/support-rooms.helpers';
import { ServiceContext } from '~/modules/system-config/service.context';

@CommandHandler(CreateOwnSupportMessageCommand)
export class CreateOwnSupportMessageHandler implements ICommandHandler<CreateOwnSupportMessageCommand, CreateSupportMessageResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly serviceContext: ServiceContext, private readonly outbox: EventOutboxService) {}
  async execute({ input }: CreateOwnSupportMessageCommand): Promise<CreateSupportMessageResponseDto> {
    const roomId = input.roomId;
    const user = this.principal.ensureUser();
    const config = await this.serviceContext.getConfig();
    const result = await this.em.transactional(async (em) => {
      const room = await findSupportRoom(em, this.principal, roomId, true, true);
      this.ensureOpen(room);
      const now = new Date();
      const message = this.createMessage(em, room, input.dto.content, SupportMessageSenderType.USER, user.id);
      const hasAutoReply = !isWithinOperatingHours(config.operation, now);
      if (hasAutoReply) this.createMessage(em, room, config.inquiry.offlineReplyMessage, SupportMessageSenderType.SYSTEM);
      await em.flush();
      this.outbox.enqueue(em, new SupportRoomRealtimeEvent(room.id, 'support.message.created'));
      return { roomId: room.id, message: SupportMessageItemDto.parseEntity(message) };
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
