import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { TimeUtil, uuid } from '@pkg/shared/common';

import { DatabaseSeeder } from '~/core/database/seeders/database.seeder';
import { env } from '~/env';
import { SystemConfigService } from '~/modules/system-config/system-config.service';

const DEMO_RESET_LOCK = 'service:demo-data:reset';
const DEMO_RESET_LOCK_TTL_SECONDS = TimeUtil.s.minute(65);

@Injectable()
export class ResetDemoDataScheduler {
  private readonly logger = new Logger(ResetDemoDataScheduler.name);

  constructor(
    private readonly em: AppEntityManager,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
    private readonly kvStore: KvStore,
    private readonly systemConfigService: SystemConfigService,
  ) {}

  @Cron('0 * * * *', { waitForCompletion: true })
  async handleResetDemoData(): Promise<void> {
    if (env.NODE_ENV !== 'production' || !env.DEMO_ENABLED) return;

    const lockToken = uuid();
    try {
      if (!await this.kvStore.setIfAbsent(DEMO_RESET_LOCK, lockToken, DEMO_RESET_LOCK_TTL_SECONDS)) return;
      const startedAt = Date.now();
      this.logger.log('Hourly demo data reset started.');
      const em = this.em.fork();
      const users = await em.execute<{ id: string }[]>('select "id" from "user"', [], 'all');
      for (let index = 0; index < users.length; index += 100) {
        await Promise.all(users.slice(index, index + 100).map((user) => this.userAuthService.revokeUserTokens(user.id)));
      }
      const schemaGenerator = em.getPlatform().getSchemaGenerator(em.getDriver(), em);
      await schemaGenerator.clear();
      await new DatabaseSeeder().run(em);
      await em.flush();
      await this.systemConfigService.syncToRedis(em.fork());
      this.logger.log(`Hourly demo data reset completed in ${Date.now() - startedAt}ms.`);
    }
    catch (error) {
      this.logger.error(
        `Hourly demo data reset failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`,
      );
    }
    finally {
      try {
        await this.kvStore.delIfValue(DEMO_RESET_LOCK, lockToken);
      }
      catch (error) {
        this.logger.error(`Failed to release the demo data reset lock. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
      }
    }
  }
}
