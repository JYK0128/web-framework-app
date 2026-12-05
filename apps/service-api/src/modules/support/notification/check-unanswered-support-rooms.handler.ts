import { type FilterQuery, QueryOrder } from '@mikro-orm/core';
import { Logger } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { TimeUtil, uuid } from '@pkg/shared/common';
import { isWithinOperatingHours } from '@pkg/shared/policy';

import { SERVICE_RUNTIME_CONFIG } from '~/app.config';
import { SupportMessage, SupportMessageSenderType, SupportRoom, SupportRoomStatus } from '~/core/database/entities/support';
import { CheckUnansweredSupportRoomsCommand } from '~/modules/support/notification/check-unanswered-support-rooms.command';
import { InquiryWebhookService } from '~/modules/support/notification/inquiry-webhook.service';
import { ServiceContext } from '~/modules/system-config/service.context';

const UNANSWERED_JOB_LOCK = 'service:support:scheduler:unanswered';
const ROOM_BATCH_SIZE = 100;
const ALERT_RECHECK_BATCH_SIZE = 10;

@CommandHandler(CheckUnansweredSupportRoomsCommand)
export class CheckUnansweredSupportRoomsHandler implements ICommandHandler<CheckUnansweredSupportRoomsCommand, void> {
  constructor(private readonly em: AppEntityManager, private readonly kvStore: KvStore, private readonly serviceContext: ServiceContext, private readonly inquiryWebhooks: InquiryWebhookService) {}
  async execute(_command: CheckUnansweredSupportRoomsCommand): Promise<void> {
    const lockToken = uuid();
    try {
      if (!await this.kvStore.setIfAbsent(
        UNANSWERED_JOB_LOCK,
        lockToken,
        TimeUtil.s.minute(SERVICE_RUNTIME_CONFIG.support.unansweredCheckIntervalMinutes * 4),
      )) return;
      try {
        const em = this.em.fork();
        const serviceConfig = await this.serviceContext.getConfig();
        if (!isWithinOperatingHours(serviceConfig.operation, new Date())) return;

        const threshold = new Date(Date.now() - serviceConfig.inquiry.unansweredThresholdMinutes * TimeUtil.ms.minute(1));
        await this.notifyUnansweredRooms(em, threshold);
      }
      finally {
        await this.kvStore.delIfValue(UNANSWERED_JOB_LOCK, lockToken);
      }
    }
    catch (error) {
      this.logger.error(`미응답 고객지원 알림 작업에 실패했습니다. 오류 유형: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }

  private readonly logger = new Logger(CheckUnansweredSupportRoomsHandler.name);

  private async notifyUnansweredRooms(em: AppEntityManager, threshold: Date): Promise<void> {
    let cursor: { lastMessageAt: Date, id: string } | undefined;
    while (true) {
      const rooms = await this.findRoomBatch(em, threshold, cursor);
      if (rooms.length === 0) return;
      const lastRoom = rooms[rooms.length - 1];
      if (!lastRoom.lastMessageAt) throw new Error('Support room batch is missing lastMessageAt');
      cursor = { lastMessageAt: lastRoom.lastMessageAt, id: lastRoom.id };
      await this.notifyRoomBatch(em, rooms, threshold);
      if (rooms.length < ROOM_BATCH_SIZE) return;
    }
  }

  private findRoomBatch(
    em: AppEntityManager,
    threshold: Date,
    cursor?: { lastMessageAt: Date, id: string },
  ): Promise<SupportRoom[]> {
    const where: FilterQuery<SupportRoom> = {
      status: { $in: [SupportRoomStatus.OPEN, SupportRoomStatus.IN_PROGRESS] },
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

  private async notifyRoomBatch(em: AppEntityManager, rooms: SupportRoom[], threshold: Date): Promise<void> {
    const latestHumanMessages = await this.findLatestHumanMessages(em, rooms.map((room) => room.id));
    const latestHumanMessageByRoom = new Map(latestHumanMessages.map((message) => [message.room.id, message]));
    const candidates = rooms.flatMap((room) => {
      const message = latestHumanMessageByRoom.get(room.id);
      return message && message.senderType === SupportMessageSenderType.USER && message.createdAt <= threshold
        ? [{ roomId: room.id, messageId: message.id }]
        : [];
    });

    for (let offset = 0; offset < candidates.length; offset += ALERT_RECHECK_BATCH_SIZE) {
      await this.notifyUnansweredRoomBatch(candidates.slice(offset, offset + ALERT_RECHECK_BATCH_SIZE), threshold);
    }
  }

  private async notifyUnansweredRoomBatch(candidates: { roomId: string, messageId: string }[], threshold: Date): Promise<void> {
    // Recheck a small batch immediately before sending so replies received during
    // pagination do not produce stale alerts without one database round trip per room.
    const em = this.em.fork();
    const currentRooms = await em.find(SupportRoom, {
      id: { $in: candidates.map(({ roomId }) => roomId) },
      status: { $in: [SupportRoomStatus.OPEN, SupportRoomStatus.IN_PROGRESS] },
    }, { fields: ['id'] });
    if (currentRooms.length === 0) return;

    const latestHumanMessages = await this.findLatestHumanMessages(em, currentRooms.map(({ id }) => id));
    const currentMessageByRoom = new Map(latestHumanMessages.map((message) => [message.room.id, message]));
    const currentCandidates = candidates.flatMap((candidate) => {
      const currentMessage = currentMessageByRoom.get(candidate.roomId);
      return currentMessage?.id === candidate.messageId
        && currentMessage.senderType === SupportMessageSenderType.USER
        && currentMessage.createdAt <= threshold
        ? [{ roomId: candidate.roomId, message: currentMessage }]
        : [];
    });

    await Promise.all(currentCandidates.map(async ({ roomId, message }) => {
      const elapsedMinutes = Math.floor((Date.now() - message.createdAt.getTime()) / TimeUtil.ms.minute(1));
      try {
        await this.inquiryWebhooks.sendUnansweredWebhook(roomId, elapsedMinutes);
      }
      catch (error) {
        this.logger.error(
          `미응답 고객지원 알림 처리에 실패했습니다. 상담 ID: ${roomId}, 오류 유형: ${error instanceof Error ? error.name : 'UnknownError'}`,
        );
      }
    }));
  }

  private async findLatestHumanMessages(em: AppEntityManager, roomIds: string[]) {
    if (roomIds.length === 0) return [];
    return em.createQueryBuilder(SupportMessage)
      .select(['id', 'room', 'senderType', 'createdAt'])
      .distinctOn('room')
      .where({
        room: { $in: roomIds },
        senderType: { $in: [SupportMessageSenderType.USER, SupportMessageSenderType.AGENT] },
      })
      .orderBy({ room: QueryOrder.ASC, createdAt: QueryOrder.DESC, id: QueryOrder.DESC })
      .getResultList();
  }
}
