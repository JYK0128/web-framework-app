import { HttpStatus } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { SupportRoomStatus } from '~/core/database/entities/support';
import { EventOutboxService } from '~/core/event-outbox.service';
import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';
import { findSupportRoom } from '~/modules/support/room/support-rooms.helpers';
import { UpdateOwnSupportRoomCommand } from '~/modules/support/room/update-own-support-room.command';
import { UpdateSupportRoomResponseDto } from '~/modules/support/room/update-support-room.response.dto';

@CommandHandler(UpdateOwnSupportRoomCommand)
export class UpdateOwnSupportRoomHandler implements ICommandHandler<UpdateOwnSupportRoomCommand, UpdateSupportRoomResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly outbox: EventOutboxService) {}
  async execute({ input }: UpdateOwnSupportRoomCommand): Promise<UpdateSupportRoomResponseDto> {
    if (input.dto.status === SupportRoomStatus.IN_PROGRESS) {
      throw new ApplicationError({ code: 'SUPPORT_ROOM_STATUS_FORBIDDEN', status: HttpStatus.FORBIDDEN });
    }
    const roomId = input.roomId;
    const result = await this.em.transactional(async (em) => {
      const room = await findSupportRoom(em, this.principal, roomId, true, true);
      const nextStatus = input.dto.status;
      const statusChanged = nextStatus !== undefined && room.status !== nextStatus;
      if (nextStatus !== undefined && statusChanged) {
        room.status = nextStatus;
        await em.flush();
        this.outbox.enqueue(em, new SupportRoomRealtimeEvent(room.id, 'support.room.status.changed'));
      }
      return { statusChanged, response: UpdateSupportRoomResponseDto.parseEntity(room) };
    });
    if (result.statusChanged) await this.outbox.dispatchPendingSafely(this.em.fork());
    return result.response;
  }
}
