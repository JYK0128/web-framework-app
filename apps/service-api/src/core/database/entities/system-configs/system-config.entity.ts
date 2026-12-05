import { Check, Entity, Index, Property } from '@mikro-orm/decorators/legacy';
import { ServiceSystemConfigCode } from '@pkg/shared/constants';

import { BaseEntity } from '~/core/database/entities/base.entity';

@Entity({ tableName: 'system_config' })
@Check({
  name: 'system_config_code_check',
  expression: '"code" in (\'operation\', \'maintenance\', \'inquiry\', \'notification\', \'oauth\', \'faqAi\')',
})
export class SystemConfig extends BaseEntity {
  @Index()
  // faqAi is service-local so shared package enums remain unchanged.
  @Property({ type: 'string', length: 100, unique: true })
  code!: ServiceSystemConfigCode | 'faqAi';

  @Property({ type: 'json' })
  value: unknown = {};

  @Property({ type: 'string', length: 255, nullable: true })
  description: string | null = null;
}
