import { LockMode } from '@mikro-orm/core';
import { HttpStatus } from '@nestjs/common';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { ApplicationError } from '@pkg/shared/common';

import { SupportRoom } from '~/core/database/entities/support';

export async function findSupportRoom(em: AppEntityManager, principal: PrincipalContext, roomId: string, mine: boolean, lockForUpdate = false): Promise<SupportRoom> {
  const user = mine ? principal.ensureUser() : null;
  const room = await em.findOne(
    SupportRoom,
    { id: roomId, ...(user ? { user: user.id } : {}) },
    lockForUpdate
      ? { refresh: true, lockMode: LockMode.PESSIMISTIC_WRITE }
      : { populate: ['user.profile', 'assignee.profile'] },
  );
  if (!room) throw new ApplicationError({ code: 'SUPPORT_ROOM_NOT_FOUND', status: HttpStatus.NOT_FOUND });
  if (lockForUpdate) await em.populate(room, ['user.profile', 'assignee.profile']);
  return room;
}
