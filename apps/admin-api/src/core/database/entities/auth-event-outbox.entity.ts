import { randomUUID } from 'node:crypto';

import { type Opt } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';

@Entity({ tableName: 'auth_event_outbox' })
@Index({ name: 'auth_event_outbox_pending_index', properties: ['publishedAt', 'availableAt', 'createdAt'] })
export class AuthEventOutbox {
  @PrimaryKey({ type: 'string', onCreate: () => randomUUID() }) id: Opt<string> = randomUUID();
  @Property({ type: 'string', length: 255 }) eventName!: string;
  @Property({ type: 'json' }) payload!: Record<string, unknown>;
  @Property({ type: 'int' }) attempts: Opt<number> = 0;
  @Property({ type: 'timestamp' }) availableAt: Opt<Date> = new Date();
  @Property({ type: 'timestamp' }) createdAt: Opt<Date> = new Date();
  @Property({ type: 'timestamp', nullable: true }) publishedAt: Opt<Date> | null = null;
  @Property({ type: 'timestamp', nullable: true }) lastFailedAt: Opt<Date> | null = null;
  @Property({ type: 'string', length: 255, nullable: true }) lockToken: Opt<string> | null = null;
  @Property({ type: 'timestamp', nullable: true }) lockedUntil: Opt<Date> | null = null;
  @Property({ type: 'string', length: 100, nullable: true }) lastErrorType: Opt<string> | null = null;
}
