import { type Opt } from '@mikro-orm/core';
import { Entity, Index, Property } from '@mikro-orm/decorators/legacy';

import { BaseEntity } from '~/core/database/entities/base.entity';

@Entity({ tableName: 'event_outbox' })
@Index({ name: 'event_outbox_pending_index', properties: ['publishedAt', 'availableAt', 'createdAt'] })
export class EventOutbox extends BaseEntity {
  @Property({ type: 'string', length: 255 }) eventName!: string;
  @Property({ type: 'json' }) payload!: Record<string, unknown>;
  @Property({ type: 'int' }) attempts: Opt<number> = 0;
  @Property({ type: 'timestamp' }) availableAt: Opt<Date> = new Date();
  @Property({ type: 'timestamp', nullable: true }) publishedAt: Opt<Date> | null = null;
  @Property({ type: 'timestamp', nullable: true }) lastFailedAt: Opt<Date> | null = null;
  @Property({ type: 'string', length: 255, nullable: true }) lockToken: Opt<string> | null = null;
  @Property({ type: 'timestamp', nullable: true }) lockedUntil: Opt<Date> | null = null;
  @Property({ type: 'string', length: 100, nullable: true }) lastErrorType: Opt<string> | null = null;
}
