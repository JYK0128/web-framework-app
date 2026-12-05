import { createLogger, z } from '@pkg/shared/common';
import { deriveSecretKey } from '@pkg/shared/server';

import { SECRET_KEY_PURPOSE } from './app.secret';

const envLogger = createLogger('service-api.env');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  DEMO_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PORT: z.coerce.number().int().positive(),

  APP_SECRET: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be a base64url-encoded 32-byte random key'),
  USER_JWT_SECRET: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be a base64url-encoded 32-byte random key'),
  MACHINE_JWT_SECRET: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be a base64url-encoded 32-byte random key'),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  LOKI_URL: z.url(),
  AWS_S3_BUCKET: z.string().trim().min(1).optional(),
  AWS_S3_REGION: z.string().trim().min(1).optional(),
  AWS_S3_ENDPOINT: z.url().optional(),
  AWS_CONFIG_FILE: z.string().trim().min(1).optional(),
  AWS_PROFILE: z.string().trim().min(1).optional(),
  CDN_URL: z.url().optional(),

  ADMIN_API_URL: z.url(),
  PORTONE_API_SECRET: z.string().trim().min(1),
  BFF_CLIENT_ID_SECRET: z.string().min(32),
  APP_BASE_URL: z.url(),
}).superRefine((value, context) => {
  if (value.APP_SECRET === value.USER_JWT_SECRET || value.APP_SECRET === value.MACHINE_JWT_SECRET || value.USER_JWT_SECRET === value.MACHINE_JWT_SECRET) {
    context.addIssue({ code: 'custom', message: 'APP_SECRET, USER_JWT_SECRET, and MACHINE_JWT_SECRET must be distinct', path: ['USER_JWT_SECRET'] });
  }
  if (Boolean(value.AWS_CONFIG_FILE) !== Boolean(value.AWS_PROFILE)) {
    context.addIssue({ code: 'custom', message: 'AWS_CONFIG_FILE and AWS_PROFILE must be set together', path: ['AWS_CONFIG_FILE'] });
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  envLogger.error('Invalid service-api environment variables', {
    issues: parsed.error.issues.map(({ code, message, path }) => ({ code, message, path })),
  });
  throw new Error('Invalid service-api environment variables');
}

const { APP_SECRET: rootSecret, ...config } = parsed.data;

// APP_SECRET is reserved for purpose-derived data-encryption keys.
export const env = {
  ...config,
  TWO_FACTOR_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.twoFactorEncryption),
  OAUTH_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.oauthClientSecretEncryption),
  NOTIFICATION_EMAIL_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.notificationEmailEncryption),
  NOTIFICATION_MESSENGER_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.notificationMessengerEncryption),
  NOTIFICATION_SMS_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.notificationSmsEncryption),
  NOTIFICATION_PUSH_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.notificationPushEncryption),
  FAQ_AI_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.faqAiEncryption),
  PII_ENCRYPTION_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.piiEncryption),
  PII_HASH_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.piiSearchHmac),
  RATE_LIMIT_IDENTITY_KEY: deriveSecretKey(rootSecret, SECRET_KEY_PURPOSE.rateLimitIdentityHmac),
};
