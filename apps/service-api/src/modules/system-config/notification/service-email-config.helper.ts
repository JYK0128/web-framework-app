import { HttpStatus } from '@nestjs/common';
import { isConfiguredEmailProviderConfig } from '@pkg/server-core/notification';
import { ApplicationError } from '@pkg/shared/common';

import { SystemContext } from '~/modules/system-config/system.context';

export async function ensureEmailNotificationConfigured(systemContext: SystemContext): Promise<void> {
  const config: unknown = (await systemContext.getNotificationConfig())?.email;
  if (!isConfiguredEmailProviderConfig(config)) {
    throw new ApplicationError({ code: 'EMAIL_NOTIFICATION_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
  }
}
