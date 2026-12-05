import { type Opt, type Rel } from '@mikro-orm/core';
import { Entity, Index, ManyToOne, Property } from '@mikro-orm/decorators/legacy';

import { User } from '~/core/database/entities/auth/user.entity';
import { BaseEntity } from '~/core/database/entities/base.entity';

export const SupportRoomStatus = {
  OPEN: 'open',
  IN_PROGRESS: 'in_progress',
  CLOSED: 'closed',
} as const;
export type SupportRoomStatus = (typeof SupportRoomStatus)[keyof typeof SupportRoomStatus];

@Entity({ tableName: 'support_room' })
@Index({ name: 'support_room_status_last_message_at_index', columns: [{ name: 'status' }, { name: 'lastMessageAt' }] })
export class SupportRoom extends BaseEntity {
  @ManyToOne(() => User, { fieldName: 'user_id', deleteRule: 'cascade' })
  user!: Rel<User>;

  @ManyToOne(() => User, { fieldName: 'assignee_id', nullable: true, deleteRule: 'set null' })
  assignee?: Rel<User> | null;

  @Property({ type: 'string', length: 255 })
  title!: string;

  @Property({ type: 'string', length: 20, default: SupportRoomStatus.OPEN })
  status: Opt<SupportRoomStatus> = SupportRoomStatus.OPEN;

  @Property({ type: 'timestamp', nullable: true })
  lastMessageAt: Opt<Date> | null = null;
}
