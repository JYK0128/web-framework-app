import { Injectable, NotFoundException } from '@nestjs/common';
import { AppEntityManager } from '@pkg/server-core/core/persistence';

import { AdminSystemConfigCode, SystemConfig } from '~/core/database/entities/system-configs';
import { decryptWebhookConfig } from '~/modules/system-config/webhook/webhook-config.crypto';

export type SystemContextConfig = {
  adminEmail: unknown
  webhook: unknown
};

@Injectable()
export class SystemContext {
  private cached: { value: SystemContextConfig, expiresAt: number } | null = null;
  private cacheGeneration = 0;

  constructor(private readonly em: AppEntityManager) {}

  invalidateCache(): void {
    this.cacheGeneration++;
    this.cached = null;
  }

  async getConfig(): Promise<SystemContextConfig> {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.value;
    const generation = this.cacheGeneration;

    const configs = await this.em.find(SystemConfig, {}, { filters: false });
    if (generation !== this.cacheGeneration) return this.getConfig();
    const valuesByCode = new Map(configs.map(({ code, value }) => [code, value]));
    const email = valuesByCode.get(AdminSystemConfigCode.EMAIL);
    const storedWebhook = valuesByCode.get(AdminSystemConfigCode.WEBHOOK);
    if (email === undefined) throw new NotFoundException(`시스템 설정을 찾을 수 없습니다: ${AdminSystemConfigCode.EMAIL}`);
    if (storedWebhook === undefined) throw new NotFoundException(`시스템 설정을 찾을 수 없습니다: ${AdminSystemConfigCode.WEBHOOK}`);
    const values: SystemContextConfig = { adminEmail: email, webhook: decryptWebhookConfig(storedWebhook) };

    this.cached = { value: values, expiresAt: Date.now() + 5_000 };
    return values;
  }
}
