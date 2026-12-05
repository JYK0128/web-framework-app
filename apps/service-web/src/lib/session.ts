import { createSessionRequestHandler, resolveTrustedClientAddress } from '@pkg/web-core/runtime/server';
import { getRequestHeader, getRequestIP } from '@tanstack/react-start/server';

import { serverEnvSchema } from '~/lib/server-env';

let handler: ReturnType<typeof createSessionRequestHandler> | undefined;
let serverEnv: ReturnType<typeof serverEnvSchema.parse> | undefined;

export function handleSessionRequest(request: Request): Promise<Response> {
  serverEnv ??= serverEnvSchema.parse(process.env);
  if (!handler) {
    handler = createSessionRequestHandler({
      backend: serverEnv.API_BASE_URL,
      appBaseUrl: serverEnv.APP_BASE_URL,
      appName: serverEnv.APP_NAME,
      password: serverEnv.SESSION_SECRET,
      secure: serverEnv.NODE_ENV === 'production',
      clientIdentitySecret: serverEnv.BFF_CLIENT_ID_SECRET,
    });
  }

  const clientAddress = resolveTrustedClientAddress(
    getRequestIP(),
    getRequestHeader('x-forwarded-for') ?? null,
    serverEnv.TRUSTED_PROXY_IPS,
  );
  return handler(request, clientAddress);
}
