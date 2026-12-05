import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppEntityManager } from '@pkg/server-core/core/persistence';

import { AuthEventOutboxService } from './auth-event-outbox.service';

@Injectable()
export class AuthEventOutboxScheduler {
  private readonly logger = new Logger(AuthEventOutboxScheduler.name);

  constructor(private readonly em: AppEntityManager, private readonly outbox: AuthEventOutboxService) {}

  @Cron(CronExpression.EVERY_5_SECONDS, { waitForCompletion: true })
  async dispatch(): Promise<void> {
    await this.outbox.dispatchPendingSafely(this.em.fork());
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, { waitForCompletion: true })
  async prune(): Promise<void> {
    try {
      await this.outbox.prunePublished(this.em.fork());
    }
    catch (error) {
      this.logger.error(`Auth event outbox cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }
}
