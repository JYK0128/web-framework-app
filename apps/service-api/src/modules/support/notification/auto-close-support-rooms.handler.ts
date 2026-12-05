import { type FilterQuery, QueryOrder } from '@mikro-orm/core';
import { Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { TimeUtil } from '@pkg/shared/common';

import { SERVICE_RUNTIME_CONFIG } from '~/app.config';
import { SupportMessage, SupportMessageSenderType, SupportRoom, SupportRoomStatus } from '~/core/database/entities/support';
import { EventOutboxService } from '~/core/event-outbox.service';
import { AutoCloseSupportRoomsCommand } from '~/modules/support/notification/auto-close-support-rooms.command';
import { SupportRoomRealtimeEvent } from '~/modules/support/room/support-room-realtime.event';
import { ServiceContext } from '~/modules/system-config/service.context';

const AUTO_CLOSE_JOB_LOCK = 'service:support:scheduler:auto-close';
const ROOM_BATCH_SIZE = 100;

@CommandHandler(AutoCloseSupportRoomsCommand)
export class AutoCloseSupportRoomsHandler implements ICommandHandler<AutoCloseSupportRoomsCommand, void> {
  constructor(private readonly em: AppEntityManager, private readonly kvStore: KvStore, private readonly serviceContext: ServiceContext, private readonly outbox: EventOutboxService) {}
  async execute(_command: AutoCloseSupportRoomsCommand): Promise<void> {
    try {
      const lockTtlMinutes = Math.max(1, SERVICE_RUNTIME_CONFIG.support.autoCloseCheckIntervalMinutes - 1);
      if (!await this.kvStore.setIfAbsent(AUTO_CLOSE_JOB_LOCK, '1', TimeUtil.s.minute(lockTtlMinutes))) return;
      const em = this.em.fork();
      const { autoCloseHours } = (await this.serviceContext.getConfig()).inquiry;
      const threshold = new Date(Date.now() - autoCloseHours * TimeUtil.ms.hour(1));
      const closedCount = await this.closeEligibleRooms(em, threshold);
      if (closedCount > 0) this.logger.log(`자동 종료된 고객지원 상담: ${closedCount}건`);
    }
    catch (error) {
      this.logger.error(`고객지원 자동 종료 작업에 실패했습니다. 오류 유형: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }

  private readonly logger = new Logger(AutoCloseSupportRoomsHandler.name);

  private async closeEligibleRooms(em: AppEntityManager, threshold: Date): Promise<number> {
    let closedCount = 0;
    let cursor: { lastMessageAt: Date, id: string } | undefined;
    while (true) {
      const rooms = await this.findRoomBatch(em, threshold, cursor);
      if (rooms.length === 0) return closedCount;
      const lastRoom = rooms[rooms.length - 1];
      if (!lastRoom.lastMessageAt) throw new Error('Support room batch is missing lastMessageAt');
      cursor = { lastMessageAt: lastRoom.lastMessageAt, id: lastRoom.id };
      const batchClosedCount = await this.closeRoomBatch(em, rooms, threshold);
      closedCount += batchClosedCount;
      if (batchClosedCount > 0) await this.outbox.dispatchPendingSafely(em.fork());
      if (rooms.length < ROOM_BATCH_SIZE) return closedCount;
    }
  }

  private findRoomBatch(
    em: AppEntityManager,
    threshold: Date,
    cursor?: { lastMessageAt: Date, id: string },
  ): Promise<SupportRoom[]> {
    const where: FilterQuery<SupportRoom> = {
      status: SupportRoomStatus.IN_PROGRESS,
      lastMessageAt: { $lte: threshold },
    };
    if (cursor) {
      where.$or = [
        { lastMessageAt: { $gt: cursor.lastMessageAt } },
        { lastMessageAt: cursor.lastMessageAt, id: { $gt: cursor.id } },
      ];
    }
    return em.find(SupportRoom, where, {
      orderBy: { lastMessageAt: QueryOrder.ASC, id: QueryOrder.ASC },
      limit: ROOM_BATCH_SIZE,
    });
  }

  private async closeRoomBatch(em: AppEntityManager, rooms: SupportRoom[], threshold: Date): Promise<number> {
    return em.transactional(async (tx) => {
      const latestMessages = await tx.createQueryBuilder(SupportMessage)
        .select(['room', 'senderType', 'createdAt'])
        .distinctOn('room')
        .where({ room: { $in: rooms.map((room) => room.id) } })
        .orderBy({ room: QueryOrder.ASC, createdAt: QueryOrder.DESC, id: QueryOrder.DESC })
        .getResultList();
      const latestMessageByRoom = new Map(latestMessages.map((message) => [message.room.id, message]));
      let closedCount = 0;

      for (const room of rooms) {
        const lastMessage = latestMessageByRoom.get(room.id);
        if (lastMessage?.senderType !== SupportMessageSenderType.AGENT || lastMessage.createdAt > threshold) continue;
        const updated = await tx.nativeUpdate(SupportRoom, {
          id: room.id,
          status: SupportRoomStatus.IN_PROGRESS,
          lastMessageAt: { $lte: threshold },
        }, {
          status: SupportRoomStatus.CLOSED,
          updatedAt: new Date(),
        });
        if (updated === 0) continue;
        this.outbox.enqueue(tx, new SupportRoomRealtimeEvent(room.id, 'support.room.status.changed'));
        closedCount++;
      }
      return closedCount;
    });
  }
}
