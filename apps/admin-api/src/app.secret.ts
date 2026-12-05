// Purpose format: <scope>/<feature>/<operation>/v1.
export const SECRET_KEY_PURPOSE = {
  oauthClientSecretEncryption: 'apps/oauth/client-secret-encryption/v1',
  twoFactorEncryption: 'apps/auth/two-factor-encryption/v1',
  adminEmailEncryption: 'apps/admin/email-encryption/v1',
  adminWebhookEncryption: 'apps/admin/webhook-url-encryption/v1',
  piiEncryption: 'apps/pii/encryption/v1',
  piiSearchHmac: 'apps/pii/search-hmac/v1',
  rateLimitIdentityHmac: 'apps/http/rate-limit-identity-hmac/v1',
} as const;
