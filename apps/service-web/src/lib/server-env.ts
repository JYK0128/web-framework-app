import { isIP } from 'node:net';

import { z } from '@pkg/shared/common';

const trustedProxyAddresses = z.string().default('').transform((value) => value
  .split(',')
  .map((address) => address.trim())
  .filter(Boolean));

export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  API_BASE_URL: z.url(),
  APP_BASE_URL: z.url(),
  APP_NAME: z.literal('service'),
  SESSION_SECRET: z.string().min(32),
  BFF_CLIENT_ID_SECRET: z.string().min(32),
  TRUSTED_PROXY_IPS: trustedProxyAddresses,
}).superRefine((value, context) => {
  if (value.NODE_ENV === 'production' && value.TRUSTED_PROXY_IPS.length === 0) {
    context.addIssue({ code: 'custom', path: ['TRUSTED_PROXY_IPS'], message: 'Configure at least one trusted proxy IP in production.' });
  }
  value.TRUSTED_PROXY_IPS.forEach((address, index) => {
    if (!isIP(address)) context.addIssue({ code: 'custom', path: ['TRUSTED_PROXY_IPS', index], message: 'Trusted proxy entries must be IP addresses.' });
  });
});
