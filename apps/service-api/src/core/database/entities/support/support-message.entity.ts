import type { Opt, Rel } from '@mikro-orm/core';
import { Entity, Index, ManyToOne, Property } from '@mikro-orm/decorators/legacy';

import { User } from '~/core/database/entities/auth/user.entity';
import { BaseEntity } from '~/core/database/entities/base.entity';

import { SupportRoom } from './support-room.entity';

export const SupportMessageSenderType = {
  USER: 'user',
  AGENT: 'agent',
  SYSTEM: 'system',
} as const;
export type SupportMessageSenderType = (typeof SupportMessageSenderType)[keyof typeof SupportMessageSenderType];

@Entity({ tableName: 'support_message' })
@Index({ name: 'support_message_room_created_at_index', columns: [{ name: 'room_id' }, { name: 'createdAt', sort: 'DESC' }, { name: 'id', sort: 'DESC' }] })
export class SupportMessage extends BaseEntity {
  @ManyToOne(() => SupportRoom, { fieldName: 'room_id', deleteRule: 'cascade' })
  room!: Rel<SupportRoom>;

  @ManyToOne(() => User, { fieldName: 'sender_user_id', nullable: true, deleteRule: 'set null' })
  senderUser?: Rel<User> | null;

  @Property({ type: 'string', length: 20 })
  senderType!: SupportMessageSenderType;

  @Property({ type: 'text' })
  content!: string;

  @Property({ type: 'timestamp', nullable: true })
  readAt: Opt<Date> | null = null;
}
