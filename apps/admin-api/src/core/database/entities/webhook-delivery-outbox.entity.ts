import { randomUUID } from 'node:crypto';

import { type Opt } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';

export interface WebhookDeliveryAlert {
  type: 'support.unanswered'
  roomId: string
  elapsedMinutes: number
  createdAt: string
}

@Entity({ tableName: 'webhook_delivery_outbox' })
@Index({ name: 'webhook_delivery_outbox_pending_index', properties: ['publishedAt', 'availableAt', 'createdAt'] })
export class WebhookDeliveryOutbox {
  @PrimaryKey({ type: 'string', onCreate: () => randomUUID() }) id: Opt<string> = randomUUID();
  @Property({ type: 'string', length: 255 }) title!: string;
  @Property({ type: 'text' }) text!: string;
  @Property({ type: 'string', length: 255, nullable: true }) cooldownKey: Opt<string> | null = null;
  @Property({ type: 'json', nullable: true }) alert: Opt<WebhookDeliveryAlert> | null = null;
  @Property({ type: 'int' }) attempts: Opt<number> = 0;
  @Property({ type: 'timestamp' }) availableAt: Opt<Date> = new Date();
  @Property({ type: 'timestamp' }) createdAt: Opt<Date> = new Date();
  @Property({ type: 'timestamp', nullable: true }) webhookSentAt: Opt<Date> | null = null;
  @Property({ type: 'timestamp', nullable: true }) alertPublishedAt: Opt<Date> | null = null;
  @Property({ type: 'timestamp', nullable: true }) publishedAt: Opt<Date> | null = null;
  @Property({ type: 'timestamp', nullable: true }) failedAt: Opt<Date> | null = null;
  @Property({ type: 'string', length: 255, nullable: true }) lockToken: Opt<string> | null = null;
  @Property({ type: 'timestamp', nullable: true }) lockedUntil: Opt<Date> | null = null;
  @Property({ type: 'string', length: 100, nullable: true }) lastErrorType: Opt<string> | null = null;
}
