import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AUTH_READER, type AuthReader } from '@pkg/server-core/auth';

@Injectable()
export class RevokedAuthFamilyCleanupScheduler {
  private readonly logger = new Logger(RevokedAuthFamilyCleanupScheduler.name);

  constructor(@Inject(AUTH_READER) private readonly authReader: AuthReader) {}

  @Cron(CronExpression.EVERY_HOUR, { waitForCompletion: true })
  async cleanup(): Promise<void> {
    try {
      await this.authReader.cleanupExpiredTokenFamilyRevocations();
    }
    catch (error) {
      this.logger.error(`Expired auth family cleanup failed. Error type: ${error instanceof Error ? error.name : 'UnknownError'}`);
    }
  }
}
