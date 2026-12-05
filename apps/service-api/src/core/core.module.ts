import { Global, HttpStatus, Module, type ModuleMetadata, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthenticationGuard, MachineAuthModule, REDIS_AUTH_STORE_NAMESPACE, RedisTokenStore, UserAuthModule } from '@pkg/server-core/auth';
import { EventBrokerModule } from '@pkg/server-core/event-broker';
import { CDN_FILE_STORAGE_OPTIONS, CDNStorageAdapter, FileStorageModule, LOCAL_FILE_STORAGE_OPTIONS, LocalStorageAdapter, S3_FILE_STORAGE_OPTIONS, S3StorageAdapter } from '@pkg/server-core/file-storage';
import { PrincipalContext, RequestContext } from '@pkg/server-core/http/contexts';
import { ApplicationErrorFilter, HttpExceptionFilter, UnexpectedExceptionFilter } from '@pkg/server-core/http/filters';
import { PermissionGuard, REQUEST_PEER_THROTTLE_OPTIONS, RequestPeerThrottleGuard } from '@pkg/server-core/http/guards';
import { ResponseTransformInterceptor } from '@pkg/server-core/http/interceptors';
import { InternalClient } from '@pkg/server-core/http/internal-client';
import { KvThrottlerStorage } from '@pkg/server-core/http/kv-throttler-storage';
import { RequestContextMiddleware, RequestLoggingMiddleware } from '@pkg/server-core/http/middlewares';
import { SanitizeHtmlPipe, TrimStringPipe } from '@pkg/server-core/http/pipes';
import { createAnonymousClientRateLimitTracker } from '@pkg/server-core/http/rate-limit-tracker';
import { KvStore, KvStoreModule } from '@pkg/server-core/kv-store';
import { LogTelemetryModule } from '@pkg/server-core/log-telemetry';
import { LoggerModule } from '@pkg/server-core/logger';
import { NotificationModule } from '@pkg/server-core/notification';
import { PhoneIdentityModule } from '@pkg/server-core/phone-identity';
import { RealtimeModule, SOCKET_IO_REDIS_KEY } from '@pkg/server-core/realtime';
import { WebhookModule } from '@pkg/server-core/webhook';
import { ApplicationError } from '@pkg/shared/common';
import { ClsModule } from 'nestjs-cls';

import { MACHINE_ALLOWED_LIST, SECURITY_CONFIG, SERVICE_ID, SERVICE_RUNTIME_CONFIG } from '~/app.config';
import { DatabaseModule } from '~/core/database/database.module';
import { env } from '~/env';

import { EventOutboxScheduler } from './event-outbox.scheduler';
import { EventOutboxService } from './event-outbox.service';
import { OrmAuthReader } from './orm-auth.reader';
import { RevokedAuthFamilyCleanupScheduler } from './revoked-auth-family-cleanup.scheduler';

const anonymousClientRateLimitTracker = createAnonymousClientRateLimitTracker(env.BFF_CLIENT_ID_SECRET);

const PERSISTENCE_MODULES = {
  imports: [
    DatabaseModule,
    KvStoreModule.forRoot({
      driver: 'redis',
      redis: { url: env.REDIS_URL },
    }),
  ],
  exports: [DatabaseModule, KvStoreModule],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const AUTH_MODULES = {
  imports: [
    UserAuthModule.forRoot(
      {
        jwt: {
          secret: env.USER_JWT_SECRET,
          issuer: SERVICE_ID,
          audience: SERVICE_ID,
          accessTokenTtlMinutes: SECURITY_CONFIG.token.accessTokenTtlMinutes,
          refreshIdleTimeoutMinutes: SECURITY_CONFIG.token.refreshIdleTimeoutMinutes,
          rememberMeDays: SECURITY_CONFIG.token.rememberMeDays,
          revokeOnLogin: SECURITY_CONFIG.token.revokeOnLogin,
        },
        policy: {
          requireEmailVerification: SECURITY_CONFIG.registration.requireEmailVerification,
          requirePhoneNumberVerification: SECURITY_CONFIG.registration.requirePhoneNumberVerification,
          passwordExpirationDays: SECURITY_CONFIG.password.expirationDays,
          passwordChangeDeferDays: SECURITY_CONFIG.password.changeDeferDays,
          twoFactorRequired: SECURITY_CONFIG.twoFactor.required,
        },
      },
      { reader: OrmAuthReader, tokenStore: RedisTokenStore, providers: [{ provide: REDIS_AUTH_STORE_NAMESPACE, useValue: SERVICE_ID }] },
    ),
    MachineAuthModule.forRoot(
      {
        connection: { targetService: 'admin-api', baseUrl: env.ADMIN_API_URL },
        auth: {
          serviceId: SERVICE_ID,
          allowedIssuers: MACHINE_ALLOWED_LIST,
          secret: env.MACHINE_JWT_SECRET,
          tokenTtlMinutes: SECURITY_CONFIG.token.machineTokenTtlMinutes,
        },
      },
      { internalClient: InternalClient },
    ),
  ],
  exports: [UserAuthModule, MachineAuthModule],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const INTEGRATION_MODULES = {
  imports: [
    NotificationModule.forRoot({
      requestTimeoutSeconds: SECURITY_CONFIG.integrations.notificationProviderRequestTimeoutSeconds,
      pushMessageTtlMinutes: SECURITY_CONFIG.integrations.pushMessageTtlMinutes,
      smtpConnectionTimeoutSeconds: SECURITY_CONFIG.integrations.smtp.connectionTimeoutSeconds,
      smtpGreetingTimeoutSeconds: SECURITY_CONFIG.integrations.smtp.greetingTimeoutSeconds,
      smtpSocketTimeoutSeconds: SECURITY_CONFIG.integrations.smtp.socketTimeoutSeconds,
    }),
    WebhookModule,
    PhoneIdentityModule.forRoot({
      apiSecret: env.PORTONE_API_SECRET,
      requestTimeoutSeconds: SECURITY_CONFIG.identityVerification.requestTimeoutSeconds,
      retry: {
        maxRetries: SECURITY_CONFIG.identityVerification.maxRetries,
        initialDelayMs: SECURITY_CONFIG.identityVerification.retryDelayMilliseconds,
        maxDelayMs: SECURITY_CONFIG.identityVerification.retryMaxDelayMilliseconds,
        backoffFactor: SECURITY_CONFIG.identityVerification.retryBackoffFactor,
        jitter: SECURITY_CONFIG.identityVerification.retryJitterEnabled,
      },
    }),
  ],
  exports: [NotificationModule, WebhookModule, PhoneIdentityModule],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const MESSAGING_MODULES = {
  imports: [
    EventBrokerModule.forRoot({
      defaultAdapter: 'redis-pubsub',
      redisPubSub: { url: env.REDIS_URL, topic: 'events' },
      redisStreams: { url: env.REDIS_URL, stream: 'service-events', maxLen: 50_000 },
      redisSharedStreams: { url: env.REDIS_URL, stream: 'shared-events', maxLen: 50_000 },
    }),
    RealtimeModule.forRoot({
      socketIo: {
        redis: { url: env.REDIS_URL, key: SOCKET_IO_REDIS_KEY },
      },
      sse: {
        redis: { url: env.REDIS_URL, key: 'service-api:sse' },
      },
    }),
  ],
  exports: [EventBrokerModule, RealtimeModule],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const STORAGE_MODULES = {
  imports: [FileStorageModule.forRoot({ local: LocalStorageAdapter, s3: S3StorageAdapter, cdn: CDNStorageAdapter }, [
    { provide: LOCAL_FILE_STORAGE_OPTIONS, useValue: SERVICE_RUNTIME_CONFIG.storage },
    { provide: S3_FILE_STORAGE_OPTIONS, useValue: { bucket: env.AWS_S3_BUCKET, region: env.AWS_S3_REGION, endpoint: env.AWS_S3_ENDPOINT, awsConfigFile: env.AWS_CONFIG_FILE, awsProfile: env.AWS_PROFILE } },
    { provide: CDN_FILE_STORAGE_OPTIONS, useValue: { baseUrl: env.CDN_URL } },
  ])],
  exports: [FileStorageModule],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const OBSERVABILITY_MODULES = {
  imports: [
    LoggerModule.forRoot({ appName: 'service-api' }),
    LogTelemetryModule.forRoot({ appName: 'service-api', loki: { url: env.LOKI_URL, timeoutMs: 5000 } }),
  ],
  exports: [LoggerModule, LogTelemetryModule],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const REQUEST_MODULES = {
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [KvStore],
      useFactory: (kvStore: KvStore) => ({
        skipIf: (context) => context.getType() !== 'http',
        throttlers: [{
          name: 'default',
          ttl: SECURITY_CONFIG.rateLimit.windowMs,
          limit: (context) => {
            const request = context.switchToHttp().getRequest<Record<string, unknown>>();
            const principal = request.user;
            if (typeof principal !== 'object' || principal === null || !('id' in principal) || typeof principal.id !== 'string') {
              return SECURITY_CONFIG.rateLimit.anonymousMaxRequests;
            }
            return 'type' in principal && principal.type === 'machine'
              ? SECURITY_CONFIG.rateLimit.machineMaxRequests
              : SECURITY_CONFIG.rateLimit.maxRequests;
          },
          blockDuration: SECURITY_CONFIG.rateLimit.blockDurationMilliseconds,
          getTracker: (request: Record<string, unknown>) => {
            const principal = request.user;
            if (typeof principal === 'object' && principal !== null && 'type' in principal && 'id' in principal
              && (principal.type === 'user' || principal.type === 'machine') && typeof principal.id === 'string') {
              return `${principal.type}:${principal.id}`;
            }
            return anonymousClientRateLimitTracker(request);
          },
        },
        {
          name: 'anonymousClient',
          ttl: SECURITY_CONFIG.rateLimit.windowMs,
          limit: SECURITY_CONFIG.rateLimit.anonymousMaxRequests,
          blockDuration: SECURITY_CONFIG.rateLimit.blockDurationMilliseconds,
          getTracker: anonymousClientRateLimitTracker,
          skipIf: (context) => {
            if (context.getType() !== 'http') return true;
            const principal = context.switchToHttp().getRequest<Record<string, unknown>>().user;
            return typeof principal === 'object' && principal !== null && 'id' in principal && typeof principal.id === 'string';
          },
        },
        ],
        storage: new KvThrottlerStorage(kvStore, SERVICE_ID),
      }),
    }),
  ],
  exports: [],
} satisfies Pick<ModuleMetadata, 'imports' | 'exports'>;

const GLOBAL_GUARDS = [
  ...(env.NODE_ENV === 'development' ? [] : [RequestPeerThrottleGuard]),
  AuthenticationGuard,
  PermissionGuard,
  ...(env.NODE_ENV === 'development' ? [] : [ThrottlerGuard]),
].map((useClass) => ({ provide: APP_GUARD, useClass }));

const GLOBAL_FILTERS = [
  UnexpectedExceptionFilter,
  HttpExceptionFilter,
  ApplicationErrorFilter,
].map((useClass) => ({ provide: APP_FILTER, useClass }));

const GLOBAL_INTERCEPTORS = [
  ResponseTransformInterceptor,
].map((useClass) => ({ provide: APP_INTERCEPTOR, useClass }));

const GLOBAL_PIPES = [
  {
    provide: APP_PIPE,
    useClass: TrimStringPipe,
  },
  {
    provide: APP_PIPE,
    useClass: SanitizeHtmlPipe,
  },
  {
    provide: APP_PIPE,
    useValue: new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      validationError: { target: true, value: false },
      exceptionFactory: (errors) =>
        new ApplicationError({
          code: 'VALIDATION_ERROR',
          status: HttpStatus.BAD_REQUEST,
          details: errors,
        }),
    }),
  },
];

@Global()
@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        saveReq: true,
        saveRes: true,
      },
    }),
    ...PERSISTENCE_MODULES.imports,
    ...AUTH_MODULES.imports,
    ...INTEGRATION_MODULES.imports,
    ...MESSAGING_MODULES.imports,
    ...STORAGE_MODULES.imports,
    ...OBSERVABILITY_MODULES.imports,
    ...REQUEST_MODULES.imports,
  ],
  providers: [
    {
      provide: REQUEST_PEER_THROTTLE_OPTIONS,
      useValue: {
        namespace: SERVICE_ID,
        windowMilliseconds: SECURITY_CONFIG.rateLimit.windowMs,
        limit: SECURITY_CONFIG.rateLimit.requestPeerMaxRequests,
        blockDurationMilliseconds: SECURITY_CONFIG.rateLimit.blockDurationMilliseconds,
      },
    },
    PrincipalContext,
    RequestContext,
    EventOutboxService,
    EventOutboxScheduler,
    RevokedAuthFamilyCleanupScheduler,
    RequestContextMiddleware,
    RequestLoggingMiddleware,
    ...GLOBAL_GUARDS,
    ...GLOBAL_FILTERS,
    ...GLOBAL_INTERCEPTORS,
    ...GLOBAL_PIPES,
  ],
  exports: [
    PrincipalContext,
    RequestContext,
    EventOutboxService,
    RequestContextMiddleware,
    RequestLoggingMiddleware,
    ...PERSISTENCE_MODULES.exports,
    ...AUTH_MODULES.exports,
    ...INTEGRATION_MODULES.exports,
    ...MESSAGING_MODULES.exports,
    ...STORAGE_MODULES.exports,
    ...OBSERVABILITY_MODULES.exports,
    ...REQUEST_MODULES.exports,
  ],
})
export class CoreModule {}
