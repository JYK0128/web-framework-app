import { HttpStatus, Injectable } from '@nestjs/common';
import { KvStore } from '@pkg/server-core/kv-store';
import { type NotificationConfigDto } from '@pkg/server-core/notification/dto';
import { ApplicationError, z } from '@pkg/shared/common';
import { decrypt, isEncrypted } from '@pkg/shared/server';
import { cloneDeep } from 'lodash-es';

import { SERVICE_RUNTIME_CONFIG } from '~/app.config';
import { transformNotificationSecrets } from '~/modules/system-config/notification/notification-config-secrets';
import { SERVICE_SYSTEM_CONTEXT_REDIS_KEY } from '~/modules/system-config/system-config.constants';

export const SystemContextSnapshotSchema = z.object({
  notification: z.record(z.string(), z.unknown()).nullable(),
  oauth: z.record(z.string(), z.unknown()).nullable(),
});

export type SystemContextSnapshot = z.infer<typeof SystemContextSnapshotSchema>;

@Injectable()
export class SystemContext {
  private cached: { value: SystemContextSnapshot, expiresAt: number } | null = null;
  private cacheGeneration = 0;

  constructor(private readonly kvStore: KvStore) {}

  invalidateCache(): void {
    this.cacheGeneration++;
    this.cached = null;
  }

  async getConfig(): Promise<SystemContextSnapshot> {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.value;
    const generation = this.cacheGeneration;

    const stored = await this.kvStore.get<unknown>(SERVICE_SYSTEM_CONTEXT_REDIS_KEY);
    if (generation !== this.cacheGeneration) return this.getConfig();
    const result = SystemContextSnapshotSchema.safeParse(stored);
    if (!result.success) {
      throw new ApplicationError({ code: stored ? 'SYSTEM_CONFIG_INVALID' : 'SYSTEM_CONFIG_UNAVAILABLE', status: stored ? HttpStatus.BAD_GATEWAY : HttpStatus.SERVICE_UNAVAILABLE });
    }
    const value = cloneDeep(result.data);
    try {
      if (value.notification) {
        transformNotificationSecrets(value.notification, (secret, key) => {
          if (!isEncrypted(secret)) throw storedSecretIsNotEncrypted();
          return decrypt(secret, key);
        });
      }
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE });
    }
    this.cached = { value, expiresAt: Date.now() + SERVICE_RUNTIME_CONFIG.systemConfigCacheTtlMilliseconds };
    return value;
  }

  async getNotificationConfig(): Promise<NotificationConfigDto | null> {
    return (await this.getConfig()).notification as NotificationConfigDto | null;
  }

  async getOAuthConfig(): Promise<Record<string, unknown>> {
    return (await this.getConfig()).oauth ?? {};
  }
}

function storedSecretIsNotEncrypted(): Error {
  return new Error('Stored system configuration secret is not encrypted');
}
