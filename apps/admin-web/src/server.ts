import { randomBytes } from 'node:crypto';

import handler, { createServerEntry } from '@tanstack/react-start/server-entry';

import { serverEnvSchema } from '~/lib/server-env';

export default createServerEntry({
  async fetch(request, options) {
    const nonce = randomBytes(32).toString('base64');
    const response = await handler.fetch(request, { ...options, context: { ...options?.context, nonce } });
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Frame-Options', 'DENY');
    const requestUrl = new URL(request.url);
    const hasPhoneVerificationReturn = ['/profile', '/verify-phone'].some((path) => requestUrl.pathname.endsWith(path))
      && ['identityVerificationId', 'code', 'message'].some((key) => requestUrl.searchParams.has(key));
    response.headers.set('Referrer-Policy', requestUrl.pathname.endsWith('/reset-password') || hasPhoneVerificationReturn ? 'no-referrer' : 'strict-origin-when-cross-origin');
    response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (response.headers.get('content-type')?.includes('text/html')) {
      const scriptPolicy = serverEnvSchema.shape.NODE_ENV.parse(process.env.NODE_ENV) === 'development' ? '\'unsafe-inline\'' : `'nonce-${nonce}'`;
      response.headers.set('Cache-Control', 'private, no-store');
      response.headers.set('Content-Security-Policy', `default-src 'self'; script-src 'self' ${scriptPolicy}; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; connect-src 'self' ws: wss:; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`);
    }
    return response;
  },
});
