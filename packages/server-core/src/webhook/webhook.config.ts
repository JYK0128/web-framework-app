import { createExternalHttpClient } from '#http/external-http-client';

export const WEBHOOK_HTTP_TIMEOUT_MS = 5000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;
export const WEBHOOK_MAX_REQUEST_BYTES = 1024 * 1024;

export function createWebhookHttpClient() {
  return createExternalHttpClient({
    timeout: WEBHOOK_HTTP_TIMEOUT_MS,
    maxContentLength: WEBHOOK_MAX_RESPONSE_BYTES,
    maxBodyLength: WEBHOOK_MAX_REQUEST_BYTES,
  });
}
