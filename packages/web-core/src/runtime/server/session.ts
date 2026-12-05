import { sealData, unsealData } from 'iron-session';
import { z } from 'zod';

import { type SessionManagerData, SessionProxy } from './session-proxy';

export type SessionHandlerOptions = {
  backend: string
  appBaseUrl: string
  appName: string
  password: string
  secure: boolean
  clientIdentitySecret: string
};

const MAX_SESSION_AGE_SECONDS = 30 * 24 * 60 * 60;
const SessionCookieSchema = z.object({
  data: z.unknown(),
  issuedAt: z.number().int().positive(),
  ttlSeconds: z.number().int().positive(),
});
const SessionDataSchema = z.union([
  z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1), ttlSeconds: z.number().int().positive(), clientId: z.string().regex(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i) }),
  z.object({ pendingOAuthTwoFactorChallenge: z.string().min(1), ttlSeconds: z.number().int().positive() }),
]);

function readCookie(request: Request, name: string): string | undefined {
  return request.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

function serializeCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function createSessionRequestHandler({ backend, appBaseUrl, appName, password, secure, clientIdentitySecret }: SessionHandlerOptions) {
  const sessionProxy = new SessionProxy({
    backend,
    origin: new URL(appBaseUrl).origin,
    appName,
    secure,
    idleSeconds: 30 * 60,
    rememberSeconds: 30 * 24 * 60 * 60,
    anonymousClientSecret: password,
    clientIdentitySecret,
  });

  return async function handleSessionRequest(request: Request, clientAddress?: string): Promise<Response> {
    let sessionData: SessionManagerData = {};
    let sessionCookie: string | undefined;
    const sealedSession = readCookie(request, sessionProxy.cookieName);
    if (sealedSession) {
      try {
        const unsealed = SessionCookieSchema.parse(await unsealData(sealedSession, { password, ttl: MAX_SESSION_AGE_SECONDS }));
        const parsedData = SessionDataSchema.safeParse(unsealed.data);
        const now = Date.now();
        if (parsedData.success && unsealed.issuedAt <= now && now - unsealed.issuedAt <= unsealed.ttlSeconds * 1_000) {
          sessionData = parsedData.data;
        }
        else {
          sessionCookie = serializeCookie(sessionProxy.cookieName, '', 0, secure);
        }
      }
      catch {
        // A malformed or expired cookie is treated as a signed-out request.
        sessionCookie = serializeCookie(sessionProxy.cookieName, '', 0, secure);
      }
    }

    const response = await sessionProxy.handle(request, {
      get data() { return sessionData; },
      clear: async () => {
        sessionData = {};
        sessionCookie = serializeCookie(sessionProxy.cookieName, '', 0, secure);
      },
      update: async (nextData) => {
        const issuedAt = Date.now();
        const value = await sealData({ data: nextData, issuedAt, ttlSeconds: nextData.ttlSeconds }, { password, ttl: MAX_SESSION_AGE_SECONDS });
        const maxAge = Math.min(nextData.ttlSeconds, MAX_SESSION_AGE_SECONDS);
        sessionCookie = serializeCookie(sessionProxy.cookieName, value, maxAge, secure);
        sessionData = nextData;
      },
    }, clientAddress);

    const headers = new Headers(response.headers);
    if (sessionCookie) headers.append('set-cookie', sessionCookie);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}

export { type PendingOAuthTwoFactorSessionData, type SessionData, type SessionManagerData, SessionProxy } from './session-proxy';
