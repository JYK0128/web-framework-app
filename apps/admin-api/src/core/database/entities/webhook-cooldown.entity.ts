import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';

@Entity({ tableName: 'webhook_cooldown' })
@Index({ name: 'webhook_cooldown_expiry_index', properties: ['expiresAt'] })
export class WebhookCooldown {
  @PrimaryKey({ type: 'string' }) key!: string;
  @Property({ type: 'timestamp' }) expiresAt!: Date;
}
