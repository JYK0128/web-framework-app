import { randomUUID } from 'node:crypto';

import { type FilterQuery, LockMode, QueryOrder } from '@mikro-orm/core';
import { HttpStatus, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { FileStorageService } from '@pkg/server-core/file-storage';
import { KvStore } from '@pkg/server-core/kv-store';
import { LoggerService } from '@pkg/server-core/logger';
import { type NotificationConfigDto } from '@pkg/server-core/notification/dto';
import { assertOAuthProviderConfigurationsAreValid, filterOAuthProviderConfigs, isOAuthProviderId } from '@pkg/server-core/oauth';
import { ApplicationError, TimeUtil, z } from '@pkg/shared/common';
import { ServiceSystemConfigCode } from '@pkg/shared/constants';
import { decrypt, encrypt, isEncrypted } from '@pkg/shared/server';
import { cloneDeep, isEqual, isPlainObject, merge } from 'lodash-es';

import { SECURITY_CONFIG } from '~/app.config';
import { SystemConfig } from '~/core/database/entities/system-configs';
import { Upload, UploadStatus } from '~/core/database/entities/uploads';
import { env } from '~/env';
import { NOTIFICATION_SECRET_PATHS, transformNotificationSecrets } from '~/modules/system-config/notification/notification-config-secrets';
import { assertEnabledNotificationProvidersAreConfigured } from '~/modules/system-config/notification/notification-provider-validation';
import { CreateOAuthIconPresignedUrlRequestDto } from '~/modules/system-config/oauth/create-oauth-icon-presigned-url.request.dto';
import { CreateOAuthIconPresignedUrlResponseDto } from '~/modules/system-config/oauth/create-oauth-icon-presigned-url.response.dto';
import { matchesOAuthIconSignature, OAUTH_ICON_SUBDIR } from '~/modules/system-config/oauth/oauth-icon.helpers';
import { ServiceContext, ServiceContextSnapshotSchema } from '~/modules/system-config/service.context';
import { SystemContext, SystemContextSnapshotSchema } from '~/modules/system-config/system.context';
import { SERVICE_CONTEXT_REDIS_KEY, SERVICE_SYSTEM_CONTEXT_REDIS_KEY } from '~/modules/system-config/system-config.constants';

const FAQ_AI_CODE = 'faqAi' as const;
const OAUTH_ICON_ORPHAN_RETENTION_MS = TimeUtil.ms.day(1);
const OAUTH_ICON_CLEANUP_BATCH_SIZE = 100;
const CONFIG_CODES = [...Object.values(ServiceSystemConfigCode), FAQ_AI_CODE];
const SERVICE_CONTEXT_CODES = [
  ServiceSystemConfigCode.OPERATION,
  ServiceSystemConfigCode.MAINTENANCE,
  ServiceSystemConfigCode.INQUIRY,
] as const;
const SYSTEM_CONTEXT_CODES = [
  ServiceSystemConfigCode.NOTIFICATION,
  ServiceSystemConfigCode.OAUTH,
] as const;
const CONTEXT_CONFIG_CODES = [...SERVICE_CONTEXT_CODES, ...SYSTEM_CONTEXT_CODES];
const OAUTH_PROVIDER_CONFIG_FIELDS = [
  'enabled',
  'name',
  'clientId',
  'clientSecret',
  'authorizeUrl',
  'tokenUrl',
  'userInfoUrl',
  'userIdPath',
  'tokenAuthMethod',
  'idTokenOnly',
  'jwksUrl',
  'issuer',
  'emailPath',
  'namePath',
  'emailVerifiedPath',
  'scope',
  'brandColor',
  'brandTextColor',
  'iconUrl',
] as const;
const CONFIG_VALUE_SCHEMA = z.record(z.string(), z.unknown()).optional();
const FAQ_AI_UPDATE_SCHEMA = z.object({
  chatProvider: z.enum(['google', 'openai', 'anthropic']).optional(),
  chatModel: z.string().trim().min(1).max(128).optional(),
  embeddingProvider: z.enum(['google', 'openai']).optional(),
  embeddingModel: z.string().trim().min(1).max(128).optional(),
  googleApiKey: z.string().max(500).nullable().optional(),
  openaiApiKey: z.string().max(500).nullable().optional(),
  anthropicApiKey: z.string().max(500).nullable().optional(),
}).strict().optional();
const UPDATE_SCHEMA = z.object(Object.fromEntries(
  CONFIG_CODES.map((code) => [code, code === FAQ_AI_CODE ? FAQ_AI_UPDATE_SCHEMA : CONFIG_VALUE_SCHEMA]),
)).strict();

type NotificationConfigValue = Record<string, unknown>;
type ParsedSystemConfigUpdates = z.infer<typeof UPDATE_SCHEMA>;

function readPath(value: unknown, path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObjectRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function writePath(value: Record<string, unknown>, path: string[], nextValue: unknown): void {
  let current = value;
  for (const key of path.slice(0, -1)) {
    if (!isObjectRecord(current[key])) current[key] = {};
    current = current[key] as Record<string, unknown>;
  }
  current[path[path.length - 1]] = nextValue;
}

@Injectable()
export class SystemConfigService implements OnModuleInit {
  private runtimeSyncPending = false;
  private runtimeSyncVersion = 0;
  private runtimeSyncPromise: Promise<void> | null = null;
  private lastRuntimeSyncWarningAt = 0;

  constructor(
    private readonly em: AppEntityManager,
    private readonly kvStore: KvStore,
    private readonly storageService: FileStorageService,
    private readonly serviceContext: ServiceContext,
    private readonly systemContext: SystemContext,
    private readonly logger: LoggerService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureNhnSmsAppKeyEncrypted();
    await this.syncToRedis(this.em.fork());
  }

  private async ensureNhnSmsAppKeyEncrypted(): Promise<void> {
    const em = this.em.fork();
    await em.transactional(async (tx) => {
      const config = await tx.findOne(SystemConfig, { code: ServiceSystemConfigCode.NOTIFICATION }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!config || !isObjectRecord(config.value)) return;

      const value = cloneDeep(config.value);
      const sms = value.sms;
      if (!isObjectRecord(sms) || !isObjectRecord(sms.nhn)) return;
      const nhn = sms.nhn;
      const appKey = nhn.appKey;
      if (typeof appKey !== 'string' || appKey.length === 0 || isEncrypted(appKey)) return;

      nhn.appKey = encrypt(appKey, env.NOTIFICATION_SMS_ENCRYPTION_KEY);
      config.value = value;
      await tx.flush();
    });
  }

  async getResponse(): Promise<Record<string, unknown>> {
    const configs = await this.em.find(SystemConfig, { code: { $in: CONFIG_CODES } }, { filters: false, orderBy: { code: 'asc' } });
    return Object.fromEntries(configs.map((config) => [config.code, config.code === FAQ_AI_CODE ? this.toPublicFaqAiValue(config.value) : this.toPublicValue(config.code, config.value)]));
  }

  async getFaqAiConfig(): Promise<Record<string, unknown>> {
    const config = await this.em.fork().findOne(SystemConfig, { code: FAQ_AI_CODE }, { filters: false });
    return config ? this.fromStoredFaqAiValue(config.value) : {};
  }

  async getNotificationConfigForTest(overrides: unknown): Promise<NotificationConfigDto> {
    const entity = await this.em.findOne(SystemConfig, { code: ServiceSystemConfigCode.NOTIFICATION }, { filters: false });
    if (!entity) throw new NotFoundException('서비스 노티피케이션 설정을 찾을 수 없습니다.');
    return this.withPreservedNotificationSecrets(entity.value, overrides) as NotificationConfigDto;
  }

  async getOAuthConfigForAuthentication(): Promise<Record<string, unknown>> {
    return this.systemContext.getOAuthConfig();
  }

  async update(input: unknown): Promise<string[]> {
    const updates = this.parseUpdates(input);
    await this.em.transactional(async (em) => {
      const configs = await this.getConfigMap(em);
      this.validateUpdateTargets(updates, configs);
      this.validateRuntimeSnapshot(updates, configs);
      this.applyUpdates(updates, configs);
      await this.markOAuthIconsReady(updates, em);
      await em.flush();
    });
    await this.syncContextsIfChanged(updates);
    return CONFIG_CODES.filter((code) => updates[code] !== undefined);
  }

  async createOAuthIconPresignedUrl(input: CreateOAuthIconPresignedUrlRequestDto): Promise<CreateOAuthIconPresignedUrlResponseDto> {
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[input.contentType];
    const filename = `${randomUUID()}.${extension}`;
    const storage = this.storageService.use('s3');
    const fileUrl = storage.getPublicUrl(OAUTH_ICON_SUBDIR, filename);
    const upload = this.em.create(Upload, {
      originalName: input.filename,
      storedName: filename,
      mimeType: input.contentType,
      size: input.fileSize,
      subDir: OAUTH_ICON_SUBDIR,
      url: fileUrl,
      status: UploadStatus.PENDING,
    });
    await this.em.flush();
    return CreateOAuthIconPresignedUrlResponseDto.parse({
      filename,
      fileUrl,
      uploadId: upload.id,
      expiresInSeconds: SECURITY_CONFIG.integrations.oauthIconPresignedUrlTtlSeconds,
    });
  }

  async uploadOAuthIcon(filename: string, contentType: string, buffer: Buffer): Promise<void> {
    await this.em.transactional(async (em) => {
      const upload = await em.findOne(Upload, { storedName: filename, subDir: OAUTH_ICON_SUBDIR }, {
        filters: false,
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!upload) throw new NotFoundException('OAuth 아이콘 업로드 요청을 찾을 수 없습니다.');
      if (upload.status !== UploadStatus.PENDING || Date.now() >= upload.createdAt.getTime() + TimeUtil.ms.second(SECURITY_CONFIG.integrations.oauthIconPresignedUrlTtlSeconds)) {
        throw new ApplicationError({ code: 'OAUTH_ICON_UPLOAD_INVALID', status: HttpStatus.BAD_REQUEST });
      }
      if (upload.mimeType !== contentType
        || buffer.length > SECURITY_CONFIG.integrations.oauthIconMaxSizeBytes
        || buffer.length !== upload.size
        || !matchesOAuthIconSignature(contentType, buffer)) {
        throw new ApplicationError({ code: 'OAUTH_ICON_UPLOAD_INVALID', status: HttpStatus.BAD_REQUEST });
      }
      await this.storageService.use('s3').saveFile(OAUTH_ICON_SUBDIR, filename, buffer, contentType);
    });
  }

  async getOAuthIcon(filename: string): Promise<{ buffer: Buffer, contentType: string }> {
    const upload = await this.em.findOne(Upload, { storedName: filename, subDir: OAUTH_ICON_SUBDIR }, { filters: false });
    if (!upload || upload.status !== UploadStatus.READY) throw new NotFoundException('OAuth 아이콘을 찾을 수 없습니다.');
    return {
      buffer: await this.storageService.use('s3').readFile(OAUTH_ICON_SUBDIR, filename, SECURITY_CONFIG.integrations.oauthIconMaxSizeBytes),
      contentType: upload.mimeType,
    };
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, { waitForCompletion: true })
  async cleanupExpiredOAuthIconUploads(): Promise<void> {
    const cutoff = new Date(Date.now()
      - TimeUtil.ms.second(SECURITY_CONFIG.integrations.oauthIconPresignedUrlTtlSeconds)
      - OAUTH_ICON_ORPHAN_RETENTION_MS);
    const em = this.em.fork();
    let cursor: { createdAt: Date, id: string } | undefined;
    while (true) {
      const uploads = await this.findExpiredOAuthIconUploads(em, cutoff, cursor);
      if (uploads.length === 0) return;
      const lastUpload = uploads[uploads.length - 1];
      cursor = { createdAt: lastUpload.createdAt, id: lastUpload.id };
      await this.deleteExpiredOAuthIconUploads(em, uploads);
      if (uploads.length < OAUTH_ICON_CLEANUP_BATCH_SIZE) return;
    }
  }

  private findExpiredOAuthIconUploads(
    em: AppEntityManager,
    cutoff: Date,
    cursor?: { createdAt: Date, id: string },
  ): Promise<Upload[]> {
    const where: FilterQuery<Upload> = {
      subDir: OAUTH_ICON_SUBDIR,
      status: UploadStatus.PENDING,
      deletedAt: null,
      createdAt: { $lt: cutoff },
    };
    if (cursor) {
      where.$or = [
        { createdAt: { $gt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { $gt: cursor.id } },
      ];
    }
    return em.find(Upload, where, {
      filters: false,
      orderBy: { createdAt: QueryOrder.ASC, id: QueryOrder.ASC },
      limit: OAUTH_ICON_CLEANUP_BATCH_SIZE,
    });
  }

  private async deleteExpiredOAuthIconUploads(em: AppEntityManager, uploads: Upload[]): Promise<void> {
    let removedCount = 0;
    for (const upload of uploads) {
      if (!await this.deleteExpiredOAuthIconUpload(upload)) continue;
      em.remove(upload);
      removedCount += 1;
    }
    if (removedCount > 0) await em.flush();
  }

  private async deleteExpiredOAuthIconUpload(upload: Upload): Promise<boolean> {
    try {
      await this.storageService.use('s3').deleteFile(upload.subDir, upload.storedName);
      return true;
    }
    catch (error) {
      this.logger.warn('Expired OAuth icon upload cleanup failed', {
        event: 'system_config.oauth_icon_cleanup.failure',
        uploadId: upload.id,
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
      return false;
    }
  }

  async syncToRedis(em: AppEntityManager = this.em): Promise<void> {
    if (this.runtimeSyncPromise) {
      await this.runtimeSyncPromise;
      return this.syncToRedis(em);
    }

    const version = this.runtimeSyncVersion;
    const sync = this.writeRuntimeSnapshots(em);
    this.runtimeSyncPromise = sync;
    try {
      await sync;
      if (version === this.runtimeSyncVersion) this.runtimeSyncPending = false;
    }
    catch (error) {
      this.runtimeSyncPending = true;
      this.runtimeSyncVersion++;
      this.logRuntimeSyncFailure(error);
      throw error;
    }
    finally {
      if (this.runtimeSyncPromise === sync) this.runtimeSyncPromise = null;
    }
  }

  private async writeRuntimeSnapshots(em: AppEntityManager): Promise<void> {
    await em.transactional(async (tx) => {
      const configs = await tx.find(SystemConfig, { code: { $in: CONTEXT_CONFIG_CODES } }, {
        filters: false,
        lockMode: LockMode.PESSIMISTIC_READ,
      });
      const values = new Map(configs.map((config) => [config.code, config.value]));
      await this.syncServiceContextToRedis(values);
      await this.syncSystemContextToRedis(values);
    });
  }

  @Cron(CronExpression.EVERY_5_SECONDS, { waitForCompletion: true })
  async retryPendingRuntimeSync(): Promise<void> {
    if (!this.runtimeSyncPending) return;
    try {
      await this.syncToRedis(this.em.fork());
    }
    catch (error) {
      this.logRuntimeSyncFailure(error);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async reconcileRuntimeConfig(): Promise<void> {
    try {
      // The fast retry flag is process-local. Reconcile from the database so another
      // instance can repair Redis after the instance that handled an update exits.
      await this.syncToRedis(this.em.fork());
    }
    catch (error) {
      this.logRuntimeSyncFailure(error);
    }
  }

  private logRuntimeSyncFailure(error: unknown): void {
    const now = Date.now();
    if (now - this.lastRuntimeSyncWarningAt < 60_000) return;
    this.lastRuntimeSyncWarningAt = now;
    this.logger.warn('System config runtime sync failed; retry remains scheduled', {
      event: 'system_config.runtime_sync.failure',
      reason: error instanceof Error ? error.name : 'UnknownError',
    });
  }

  private async syncServiceContextToRedis(values: Map<SystemConfig['code'], unknown>): Promise<void> {
    const result = ServiceContextSnapshotSchema.safeParse({
      operation: values.get(ServiceSystemConfigCode.OPERATION),
      maintenance: values.get(ServiceSystemConfigCode.MAINTENANCE),
      inquiry: values.get(ServiceSystemConfigCode.INQUIRY),
    });
    if (!result.success) {
      throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE, details: result.error.issues });
    }
    const current = await this.kvStore.get<unknown>(SERVICE_CONTEXT_REDIS_KEY);
    if (isEqual(current, result.data)) return;
    await this.kvStore.set(SERVICE_CONTEXT_REDIS_KEY, result.data);
    this.serviceContext.invalidateCache();
  }

  private async syncSystemContextToRedis(values: Map<SystemConfig['code'], unknown>): Promise<void> {
    const notification = values.get(ServiceSystemConfigCode.NOTIFICATION);
    const oauth = values.get(ServiceSystemConfigCode.OAUTH);
    const result = SystemContextSnapshotSchema.safeParse({
      notification: isPlainObject(notification) ? notification : null,
      oauth: isPlainObject(oauth) ? this.filterOAuthProviderConfigFields(oauth as Record<string, unknown>) : null,
    });
    if (!result.success) {
      throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE, details: result.error.issues });
    }
    const current = await this.kvStore.get<unknown>(SERVICE_SYSTEM_CONTEXT_REDIS_KEY);
    if (isEqual(current, result.data)) return;
    await this.kvStore.set(SERVICE_SYSTEM_CONTEXT_REDIS_KEY, result.data);
    this.systemContext.invalidateCache();
  }

  private toStoredValue(code: SystemConfig['code'], value: unknown): unknown {
    if (!isPlainObject(value)) return value;
    const next = cloneDeep(value) as NotificationConfigValue;
    if (code === FAQ_AI_CODE) return this.encryptFaqAiSecrets(next);
    if (code === ServiceSystemConfigCode.OAUTH) {
      for (const provider of Object.values(next)) {
        if (!isPlainObject(provider)) continue;
        const providerConfig = provider as Record<string, unknown>;
        const clientSecret = providerConfig.clientSecret;
        if (typeof clientSecret === 'string' && clientSecret.length > 0 && !isEncrypted(clientSecret)) {
          providerConfig.clientSecret = encrypt(clientSecret, env.OAUTH_ENCRYPTION_KEY);
        }
      }
      return next;
    }
    if (code !== ServiceSystemConfigCode.NOTIFICATION) return value;
    transformNotificationSecrets(next, (secret, key) => isEncrypted(secret) ? secret : encrypt(secret, key));
    return next;
  }

  private encryptFaqAiSecrets(value: NotificationConfigValue): NotificationConfigValue {
    for (const key of ['googleApiKey', 'openaiApiKey', 'anthropicApiKey']) {
      const secret = value[key];
      if (typeof secret === 'string' && secret.length > 0 && !isEncrypted(secret)) value[key] = encrypt(secret, env.FAQ_AI_ENCRYPTION_KEY);
    }
    return value;
  }

  private fromStoredValue(code: SystemConfig['code'], value: unknown): unknown {
    if (code !== ServiceSystemConfigCode.NOTIFICATION || !isPlainObject(value)) return value;
    const next = cloneDeep(value) as NotificationConfigValue;
    transformNotificationSecrets(next, (secret, key) => {
      if (!isEncrypted(secret)) throw storedSecretIsNotEncrypted();
      return decryptStoredSecret(secret, key);
    });
    return next;
  }

  private fromStoredFaqAiValue(value: unknown): Record<string, unknown> {
    if (!isPlainObject(value)) return {};
    const next = cloneDeep(value) as Record<string, unknown>;
    for (const key of ['googleApiKey', 'openaiApiKey', 'anthropicApiKey']) {
      const secret = next[key];
      if (typeof secret !== 'string' || secret.length === 0) continue;
      if (!isEncrypted(secret)) throw storedSecretIsNotEncrypted();
      next[key] = decryptStoredSecret(secret, env.FAQ_AI_ENCRYPTION_KEY);
    }
    return next;
  }

  private toPublicFaqAiValue(value: unknown): Record<string, unknown> {
    const stored = isObjectRecord(value) ? value : {};
    return {
      chatProvider: stored.chatProvider,
      chatModel: stored.chatModel,
      embeddingProvider: stored.embeddingProvider,
      embeddingModel: stored.embeddingModel,
      googleApiKey: '',
      openaiApiKey: '',
      anthropicApiKey: '',
    };
  }

  private toPublicValue(code: SystemConfig['code'], value: unknown): unknown {
    if (code === ServiceSystemConfigCode.OAUTH && isPlainObject(value)) {
      const publicValue = this.filterOAuthProviderConfigFields(value as Record<string, unknown>);
      for (const provider of Object.values(publicValue)) {
        if (!isPlainObject(provider)) continue;
        const providerConfig = provider as Record<string, unknown>;
        if (typeof providerConfig.clientSecret === 'string' && providerConfig.clientSecret.length > 0) providerConfig.clientSecret = '';
      }
      return publicValue;
    }
    if (code !== ServiceSystemConfigCode.NOTIFICATION || !isPlainObject(value)) return value;
    const publicValue = cloneDeep(value) as NotificationConfigValue;
    for (const secretPath of NOTIFICATION_SECRET_PATHS) {
      writePath(publicValue, secretPath.split('.'), '');
    }
    return publicValue;
  }

  private withPreservedNotificationSecrets(current: unknown, incoming: unknown): unknown {
    const currentValue = isPlainObject(current) ? this.fromStoredValue(ServiceSystemConfigCode.NOTIFICATION, current) : {};
    const incomingValue = isObjectRecord(incoming) ? incoming : {};
    const merged = merge({}, currentValue, incomingValue);
    for (const secretPath of NOTIFICATION_SECRET_PATHS) {
      const path = secretPath.split('.');
      const currentSecret = readPath(currentValue, path);
      const incomingSecret = readPath(incomingValue, path);
      if (typeof currentSecret === 'string' && currentSecret.length > 0 && (!incomingSecret || incomingSecret === '')) {
        writePath(merged, path, currentSecret);
      }
    }
    return merged;
  }

  private withPreservedOAuthSecrets(current: unknown, incoming: unknown): unknown {
    const currentValue = isPlainObject(current) ? this.filterOAuthProviderConfigFields(current as Record<string, unknown>) : {};
    const incomingValue = isPlainObject(incoming) ? cloneDeep(incoming) as Record<string, unknown> : {};
    const unsupportedProviderIds = Object.keys(incomingValue).filter((providerId) => !isOAuthProviderId(providerId));
    if (unsupportedProviderIds.length > 0) {
      throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.BAD_REQUEST, details: { unsupportedOAuthProviders: unsupportedProviderIds } });
    }
    const unsupportedFields = Object.entries(incomingValue).flatMap(([providerId, provider]) => {
      if (!isPlainObject(provider)) return [];
      const fields = Object.keys(provider as Record<string, unknown>).filter((field) => !OAUTH_PROVIDER_CONFIG_FIELDS.includes(field as typeof OAUTH_PROVIDER_CONFIG_FIELDS[number]));
      return fields.map((field) => ({ providerId, field }));
    });
    if (unsupportedFields.length > 0) {
      throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.BAD_REQUEST, details: { unsupportedOAuthProviderFields: unsupportedFields } });
    }
    const mergedValue = { ...currentValue, ...incomingValue };
    for (const [providerId, provider] of Object.entries(incomingValue)) {
      if (!isPlainObject(provider)) continue;
      const providerConfig = provider as Record<string, unknown>;
      const incomingSecret = providerConfig.clientSecret;
      const currentProvider = currentValue[providerId];
      const currentSecret = isPlainObject(currentProvider) ? (currentProvider as Record<string, unknown>).clientSecret : undefined;
      if ((incomingSecret !== undefined && (typeof incomingSecret !== 'string' || incomingSecret.length > 0))
        || typeof currentSecret !== 'string' || currentSecret.length === 0) continue;
      if (!isEncrypted(currentSecret)) throw storedSecretIsNotEncrypted();
      providerConfig.clientSecret = decryptStoredSecret(currentSecret, env.OAUTH_ENCRYPTION_KEY);
    }
    return mergedValue;
  }

  private filterOAuthProviderConfigFields(value: Record<string, unknown>): Record<string, unknown> {
    const providers = filterOAuthProviderConfigs(value);
    return Object.fromEntries(Object.entries(providers).map(([providerId, provider]) => {
      if (!isPlainObject(provider)) return [providerId, provider];
      return [
        providerId,
        Object.fromEntries(Object.entries(provider as Record<string, unknown>)
          .filter(([field]) => OAUTH_PROVIDER_CONFIG_FIELDS.includes(
            field as typeof OAUTH_PROVIDER_CONFIG_FIELDS[number],
          ))),
      ];
    }));
  }

  private parseUpdates(input: unknown): ParsedSystemConfigUpdates {
    const parsed = UPDATE_SCHEMA.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.BAD_REQUEST, details: parsed.error.issues });
    }
    return parsed.data;
  }

  private async getConfigMap(em: AppEntityManager): Promise<Map<SystemConfig['code'], SystemConfig>> {
    const configs = await em.find(SystemConfig, { code: { $in: CONFIG_CODES } }, {
      filters: false,
      lockMode: LockMode.PESSIMISTIC_WRITE,
    });
    return new Map(configs.map((config) => [config.code, config]));
  }

  private validateUpdateTargets(updates: ParsedSystemConfigUpdates, configs: Map<SystemConfig['code'], SystemConfig>): void {
    for (const code of Object.keys(updates)) {
      if (!configs.has(code as SystemConfig['code'])) throw new NotFoundException(`Unknown system config: ${code}`);
    }
  }

  private validateRuntimeSnapshot(updates: ParsedSystemConfigUpdates, configs: Map<SystemConfig['code'], SystemConfig>): void {
    const serviceContext = {
      operation: updates.operation ?? configs.get(ServiceSystemConfigCode.OPERATION)?.value,
      maintenance: updates.maintenance ?? configs.get(ServiceSystemConfigCode.MAINTENANCE)?.value,
      inquiry: updates.inquiry ?? configs.get(ServiceSystemConfigCode.INQUIRY)?.value,
    };
    const systemContext = {
      notification: updates.notification ?? configs.get(ServiceSystemConfigCode.NOTIFICATION)?.value ?? null,
      oauth: updates.oauth ?? configs.get(ServiceSystemConfigCode.OAUTH)?.value ?? null,
    };
    const serviceResult = ServiceContextSnapshotSchema.safeParse(serviceContext);
    const systemResult = SystemContextSnapshotSchema.safeParse(systemContext);
    if (!serviceResult.success || !systemResult.success) {
      const issues = [
        ...(serviceResult.success ? [] : serviceResult.error.issues),
        ...(systemResult.success ? [] : systemResult.error.issues),
      ];
      throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.BAD_REQUEST, details: issues });
    }
  }

  private applyUpdates(updates: ParsedSystemConfigUpdates, configs: Map<SystemConfig['code'], SystemConfig>): void {
    for (const [code, value] of Object.entries(updates)) {
      if (value === undefined) continue;
      const config = configs.get(code as SystemConfig['code']);
      if (!config) throw new NotFoundException(`Unknown system config: ${code}`);
      const next = this.prepareConfigValue(code as SystemConfig['code'], config.value, value);
      config.value = this.toStoredValue(code as SystemConfig['code'], next);
    }
  }

  private prepareConfigValue(code: SystemConfig['code'], current: unknown, incoming: unknown): unknown {
    if (code === FAQ_AI_CODE) {
      const previous = this.fromStoredFaqAiValue(current);
      const next = { ...previous, ...(isPlainObject(incoming) ? cloneDeep(incoming) as Record<string, unknown> : {}) };
      for (const key of ['googleApiKey', 'openaiApiKey', 'anthropicApiKey']) {
        if (next[key] === '') next[key] = previous[key] ?? '';
        else if (next[key] === null) next[key] = '';
      }
      return next;
    }
    if (code === ServiceSystemConfigCode.NOTIFICATION) {
      const next = this.withPreservedNotificationSecrets(current, incoming);
      assertEnabledNotificationProvidersAreConfigured(next);
      return next;
    }
    if (code !== ServiceSystemConfigCode.OAUTH) return incoming;
    const next = this.withPreservedOAuthSecrets(current, incoming);
    assertOAuthProviderConfigurationsAreValid(next, env.NODE_ENV === 'development');
    return next;
  }

  private async markOAuthIconsReady(updates: ParsedSystemConfigUpdates, em: AppEntityManager): Promise<void> {
    const iconUrls = Object.values(updates.oauth ?? {})
      .map((provider) => (provider as { iconUrl?: unknown } | undefined)?.iconUrl)
      .filter((url): url is string => typeof url === 'string' && url.length > 0);
    if (iconUrls.length === 0) return;
    const uploads = await em.find(Upload, { url: { $in: iconUrls }, subDir: OAUTH_ICON_SUBDIR }, {
      filters: false,
      lockMode: LockMode.PESSIMISTIC_WRITE,
    });
    for (const upload of uploads) {
      if (upload.status === UploadStatus.READY) continue;
      if (upload.status !== UploadStatus.PENDING
        || Date.now() >= upload.createdAt.getTime() + TimeUtil.ms.second(SECURITY_CONFIG.integrations.oauthIconPresignedUrlTtlSeconds)) {
        throw new ApplicationError({ code: 'OAUTH_ICON_UPLOAD_INVALID', status: HttpStatus.BAD_REQUEST });
      }

      let buffer: Buffer;
      try {
        buffer = await this.storageService.use('s3').readFile(
          upload.subDir,
          upload.storedName,
          SECURITY_CONFIG.integrations.oauthIconMaxSizeBytes,
        );
      }
      catch (error) {
        if (error instanceof ApplicationError && error.code === 'STORAGE_FILE_NOT_FOUND') {
          throw new ApplicationError({ code: 'OAUTH_ICON_UPLOAD_INVALID', status: HttpStatus.BAD_REQUEST });
        }
        throw error;
      }
      if (buffer.length !== upload.size || !matchesOAuthIconSignature(upload.mimeType, buffer)) {
        throw new ApplicationError({ code: 'OAUTH_ICON_UPLOAD_INVALID', status: HttpStatus.BAD_REQUEST });
      }
      upload.status = UploadStatus.READY;
    }
  }

  private async syncContextsIfChanged(updates: ParsedSystemConfigUpdates): Promise<void> {
    const changed = Object.keys(updates).some((code) => CONTEXT_CONFIG_CODES.includes(code as typeof CONTEXT_CONFIG_CODES[number]));
    if (!changed) return;
    try {
      await this.syncToRedis();
    }
    catch {
      throw new ApplicationError({
        code: 'SYSTEM_CONFIG_RUNTIME_SYNC_FAILED',
        status: HttpStatus.SERVICE_UNAVAILABLE,
      });
    }
  }
}

function storedSecretIsNotEncrypted(): ApplicationError {
  return new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE });
}

function decryptStoredSecret(value: string, key: string): string {
  try {
    return decrypt(value, key);
  }
  catch (error) {
    throw ApplicationError.from(error, { code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE });
  }
}
