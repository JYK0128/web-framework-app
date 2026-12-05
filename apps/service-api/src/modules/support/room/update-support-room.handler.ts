import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';

import { EventOutboxService } from '~/core/event-outbox.service';
import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';
import { findSupportRoom } from '~/modules/support/room/support-rooms.helpers';
import { UpdateSupportRoomCommand } from '~/modules/support/room/update-support-room.command';
import { UpdateSupportRoomResponseDto } from '~/modules/support/room/update-support-room.response.dto';

@CommandHandler(UpdateSupportRoomCommand)
export class UpdateSupportRoomHandler implements ICommandHandler<UpdateSupportRoomCommand, UpdateSupportRoomResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly outbox: EventOutboxService) {}
  async execute({ input }: UpdateSupportRoomCommand): Promise<UpdateSupportRoomResponseDto> {
    const roomId = input.roomId;
    const result = await this.em.transactional(async (em) => {
      const room = await findSupportRoom(em, this.principal, roomId, false, true);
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
