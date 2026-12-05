import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { createLogger } from '@pkg/shared/common';
import { z } from 'zod';

const SessionSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  ttlSeconds: z.number().int().positive(),
  clientId: z.string().regex(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i),
});
const PendingOAuthTwoFactorSchema = z.object({
  pendingOAuthTwoFactorChallenge: z.string().min(1),
  ttlSeconds: z.number().int().positive(),
});
const OAuthCallbackBodySchema = z.looseObject({
  data: z.looseObject({
    requiresTwoFactor: z.boolean(),
    returnTo: z.string(),
    twoFactorChallengeToken: z.string().min(1).optional(),
    challengeTtlSeconds: z.number().int().positive().optional(),
    accessToken: z.string().min(1).optional(),
    refreshToken: z.string().min(1).optional(),
  }),
});
export type SessionData = z.infer<typeof SessionSchema>;
export type PendingOAuthTwoFactorSessionData = z.infer<typeof PendingOAuthTwoFactorSchema>;
export type SessionManagerData = Partial<SessionData> & Partial<PendingOAuthTwoFactorSessionData>;
export type SessionManager = {
  data: SessionManagerData
  update: (data: SessionData | PendingOAuthTwoFactorSessionData) => Promise<unknown>
  clear: () => Promise<unknown>
};

type Options = {
  backend: string
  origin: string
  appName: string
  secure: boolean
  idleSeconds: number
  rememberSeconds: number
  anonymousClientSecret: string
  clientIdentitySecret: string
};

const LOGIN_PATHS = ['/api/v1/auth/login', '/api/v1/auth/login/2fa'];
const TWO_FACTOR_LOGIN_PATH = LOGIN_PATHS[1];
const OAUTH_SESSION_CHALLENGE_SENTINEL = 'oauth-session-challenge';
const REFRESH_PATH = '/api/v1/auth/refresh';
const LOGOUT_PATH = '/api/v1/auth/logout';
const FAQ_CHAT_PATH = '/api/v1/faqs/chat';
const ANONYMOUS_CLIENT_HEADER = 'x-anonymous-client-id';
const CLIENT_ADDRESS_HEADER = 'x-bff-client-address';
const ANONYMOUS_CLIENT_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;
const SSE_MAX_CONNECTION_MS = 60_000;
const FAQ_CHAT_REQUEST_TIMEOUT_MS = 75_000;
const DEFAULT_UPSTREAM_REQUEST_TIMEOUT_MS = 30_000;
const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PROXY_BODY_READ_MS = 30_000;
const TOKEN_PATHS = [...LOGIN_PATHS, REFRESH_PATH];
const TokenBodySchema = z.looseObject({ data: z.looseObject({ accessToken: z.string().min(1), refreshToken: z.string().min(1) }) });
const AccessTokenClaimsSchema = z.object({ rememberMe: z.boolean(), tokenUse: z.literal('access'), exp: z.number().int().positive() });
const logger = createLogger('web-session-proxy');

class SessionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function cookieValue(headers: Headers, name: string): string | undefined {
  return headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

function oauthStateCookieName(baseName: string, state: string): string {
  if (state.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(state)) throw new SessionError(403, 'OAUTH_STATE_INVALID');
  return `${baseName}_${state}`;
}

function failure(status: number, code: string): Response {
  return Response.json({ statusCode: status, errorCode: code, message: code }, { status, headers: { 'cache-control': 'no-store' } });
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  }
  catch {
    // Cleanup failures must not replace the upstream status or session result.
  }
}

function normalizeUpstreamPath(url: URL, backend: string): { url: URL, path: string } {
  const upstreamUrl = new URL(`${url.pathname}${url.search}`, backend);
  if (upstreamUrl.origin !== new URL(backend).origin) throw new SessionError(400, 'INVALID_REQUEST');

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(upstreamUrl.pathname);
  }
  catch {
    throw new SessionError(400, 'INVALID_REQUEST');
  }
  const normalizedDecodedUrl = new URL(decodedPath, backend);
  if (normalizedDecodedUrl.origin !== upstreamUrl.origin
    || normalizedDecodedUrl.pathname !== upstreamUrl.pathname
    || decodedPath.includes('//')
    || decodedPath.includes('\\')) {
    throw new SessionError(400, 'INVALID_REQUEST');
  }

  return {
    url: upstreamUrl,
    path: decodedPath.replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase(),
  };
}

/** Start encrypts API credentials in an HttpOnly cookie; plaintext tokens never reach client code. */
export class SessionProxy {
  private readonly options: Options;
  readonly cookieName: string;
  private readonly anonymousClientCookieName: string;

  constructor(options: Options) {
    this.options = options;
    this.cookieName = `${options.appName}_session`;
    this.anonymousClientCookieName = `${options.appName}_anonymous_client`;
  }

  async handle(request: Request, manager: SessionManager, clientAddress?: string): Promise<Response> {
    try {
      return await this.forward(request, manager, clientAddress);
    }
    catch (error) {
      if (error instanceof SessionError) return failure(error.status, error.code);
      if (error instanceof Error && error.name === 'TimeoutError') {
        logger.warn('Session proxy request timed out', {
          event: 'session.proxy.failure',
          reason: 'timeout',
          method: request.method,
        });
        return failure(504, 'SESSION_UPSTREAM_TIMEOUT');
      }
      // Never serialize upstream errors: they can include Authorization or refresh credentials.
      logger.error('Session proxy request failed', {
        event: 'session.proxy.failure',
        reason: error instanceof Error ? error.name : 'UnknownError',
        method: request.method,
      });
      return failure(503, 'SESSION_UPSTREAM_UNAVAILABLE');
    }
  }

  private cookie(name: string, value: string, maxAge: number): string {
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.options.secure ? '; Secure' : ''}`;
  }

  private async upstream(
    path: string,
    method: string,
    headers: Headers,
    body?: ArrayBuffer | string,
    signal?: AbortSignal,
    eventStreamDeadline = Date.now() + SSE_MAX_CONNECTION_MS,
    requestTimeoutMs = DEFAULT_UPSTREAM_REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    const resetTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => controller.abort(new DOMException('Upstream request timed out', 'TimeoutError')), requestTimeoutMs);
    };
    const clearTimeoutOnEnd = () => clearTimeout(timeout);
    resetTimeout();
    try {
      const response = await fetch(new URL(path, this.options.backend), {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      });
      const isEventStream = response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream') === true;
      if (!response.body) {
        clearTimeoutOnEnd();
        return response;
      }

      if (isEventStream) {
        clearTimeoutOnEnd();
        timeout = setTimeout(() => controller.abort(new DOMException('Event stream timed out', 'TimeoutError')), Math.max(1, eventStreamDeadline - Date.now()));
      }
      else {
        resetTimeout();
      }
      const reader = response.body.getReader();
      const responseBody = new ReadableStream<Uint8Array>({
        async pull(streamController) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              clearTimeoutOnEnd();
              reader.releaseLock();
              streamController.close();
              return;
            }
            if (!isEventStream) resetTimeout();
            streamController.enqueue(chunk.value);
          }
          catch (error) {
            clearTimeoutOnEnd();
            reader.releaseLock();
            logger.error('Session proxy response stream failed', {
              event: 'session.proxy.failure',
              reason: error instanceof Error ? error.name : 'UnknownError',
              method,
            });
            streamController.error(error);
          }
        },
        async cancel(reason) {
          clearTimeoutOnEnd();
          controller.abort(reason);
          try {
            await reader.cancel(reason);
          }
          finally {
            reader.releaseLock();
          }
        },
      });
      return new Response(responseBody, { status: response.status, statusText: response.statusText, headers: response.headers });
    }
    catch (error) {
      clearTimeoutOnEnd();
      throw error;
    }
  }

  private async tokens(response: Response): Promise<{ session: SessionData, body: z.infer<typeof TokenBodySchema> }> {
    try {
      return this.tokensFromBody(await response.json());
    }
    catch (error) {
      if (error instanceof SessionError) throw error;
      throw new SessionError(502, 'SESSION_TOKEN_RESPONSE_INVALID');
    }
  }

  private tokensFromBody(value: unknown): { session: SessionData, body: z.infer<typeof TokenBodySchema> } {
    try {
      const body = TokenBodySchema.parse(value);
      const refreshToken = body.data.refreshToken;
      // These claims come exclusively from the trusted API response, never from browser input.
      const claims = AccessTokenClaimsSchema.parse(decodeJwtPayload(body.data.accessToken));
      const ttlSeconds = claims.rememberMe ? this.options.rememberSeconds : this.options.idleSeconds;
      return { session: { accessToken: body.data.accessToken, refreshToken, ttlSeconds, clientId: randomUUID() }, body };
    }
    catch {
      throw new SessionError(502, 'SESSION_TOKEN_RESPONSE_INVALID');
    }
  }

  // API refresh tokens are single-use. Share concurrent rotations within this server process.
  private readonly refreshes = new Map<string, Promise<SessionData>>();
  private readonly refreshWrites = new Map<string, Set<Promise<unknown>>>();
  private readonly refreshesBlockedByLogout = new Map<string, ReturnType<typeof setTimeout>>();

  private async refresh(current: SessionData, manager: SessionManager): Promise<SessionData> {
    let pending = this.refreshes.get(current.refreshToken);
    if (!pending) {
      pending = (async () => {
        const headers = new Headers({ 'content-type': 'application/json' });
        headers.set(ANONYMOUS_CLIENT_HEADER, this.signClientId(current.clientId));
        const response = await this.upstream(REFRESH_PATH, 'POST', headers, JSON.stringify({ refreshToken: current.refreshToken }), AbortSignal.timeout(30_000));
        if (!response.ok) {
          await discardBody(response);
          throw new SessionError(response.status === 401 ? 401 : 502, response.status === 401 ? 'AUTHENTICATION_REQUIRED' : 'SESSION_REFRESH_FAILED');
        }
        return { ...(await this.tokens(response)).session, clientId: current.clientId };
      })().finally(() => {
        if (this.refreshes.get(current.refreshToken) === pending) this.refreshes.delete(current.refreshToken);
      });
      this.refreshes.set(current.refreshToken, pending);
    }
    try {
      const session = await pending;
      if (this.refreshesBlockedByLogout.has(current.refreshToken)) {
        await manager.clear();
        throw new SessionError(401, 'AUTHENTICATION_REQUIRED');
      }
      const write = manager.update(session);
      let writes = this.refreshWrites.get(current.refreshToken);
      if (!writes) {
        writes = new Set();
        this.refreshWrites.set(current.refreshToken, writes);
      }
      writes.add(write);
      try {
        await write;
      }
      catch (error) {
        await this.revokeIssuedSession(session, 'session.refresh.persist_failure');
        await manager.clear();
        throw error;
      }
      finally {
        writes.delete(write);
        if (writes.size === 0) this.refreshWrites.delete(current.refreshToken);
      }
      return session;
    }
    catch (error) {
      if (error instanceof SessionError && error.status === 401) await manager.clear();
      if (error instanceof SessionError && error.code === 'SESSION_TOKEN_RESPONSE_INVALID') {
        await this.revokeIssuedSession(current, 'session.refresh.response_invalid');
        await manager.clear();
      }
      throw error;
    }
  }

  private async revoke(session: SessionData): Promise<void> {
    this.blockRefreshUpdates(session.refreshToken);
    // Logout must revoke the newest token when it overlaps a rotation.
    const pending = this.refreshes.get(session.refreshToken);
    let current = session;
    if (pending) {
      try {
        current = await pending;
      }
      catch {
        // If rotation failed or its response was lost, revoking the old token
        // either removes it or triggers family-wide reuse detection.
      }
    }
    await this.waitForRefreshWrites(session.refreshToken);
    const response = await this.upstream(LOGOUT_PATH, 'POST', new Headers({ 'content-type': 'application/json' }), JSON.stringify({ refreshToken: current.refreshToken, accessToken: current.accessToken }));
    if (!response.ok) {
      await discardBody(response);
      throw new SessionError(502, 'SESSION_LOGOUT_FAILED');
    }
    await discardBody(response);
  }

  private async revokeIssuedSession(session: SessionData, event: string): Promise<void> {
    try {
      await this.revoke(session);
    }
    catch (error) {
      logger.error('Unable to revoke an API session after the web session failed', {
        event,
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private blockRefreshUpdates(refreshToken: string): void {
    const existing = this.refreshesBlockedByLogout.get(refreshToken);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => this.refreshesBlockedByLogout.delete(refreshToken), 65_000);
    timer.unref();
    this.refreshesBlockedByLogout.set(refreshToken, timer);
  }

  private async waitForRefreshWrites(refreshToken: string): Promise<void> {
    while (true) {
      const writes = this.refreshWrites.get(refreshToken);
      if (!writes?.size) return;
      await Promise.allSettled([...writes]);
    }
  }

  private validate(request: Request, url: URL, path: string, oauthBegin: boolean, oauthCallback: boolean, oauthCookieName: string): void {
    if (!path.startsWith('/api/')) throw new SessionError(404, 'NOT_FOUND');
    this.validateRequestOrigin(request, oauthBegin);
    if (oauthCallback) this.validateOAuthCallback(request, url, oauthCookieName);
    if ([...TOKEN_PATHS, LOGOUT_PATH].includes(path) && request.method !== 'POST') throw new SessionError(405, 'METHOD_NOT_ALLOWED');
  }

  private validateRequestOrigin(request: Request, oauthBegin: boolean): void {
    const methodIsSafe = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (!methodIsSafe) {
      // Validate against the configured public origin, rather than trusting Host/forwarded headers.
      if (request.headers.get('origin') !== this.options.origin || request.headers.get('sec-fetch-site') === 'cross-site') {
        throw new SessionError(403, 'CSRF_VALIDATION_FAILED');
      }
      return;
    }
    if (oauthBegin) this.validateOAuthBeginOrigin(request);
  }

  private validateOAuthBeginOrigin(request: Request): void {
    const fetchSite = request.headers.get('sec-fetch-site');
    const origin = request.headers.get('origin');
    const referer = request.headers.get('referer');
    const hasSameOriginEvidence = fetchSite === 'same-origin'
      || fetchSite === 'none'
      || origin === this.options.origin
      || (referer !== null && this.isSameOriginReferer(referer));
    if ((fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none')
      || (origin !== null && origin !== this.options.origin)
      || (referer !== null && !this.isSameOriginReferer(referer))
      || !hasSameOriginEvidence) {
      throw new SessionError(403, 'CSRF_VALIDATION_FAILED');
    }
  }

  private isSameOriginReferer(referer: string): boolean {
    try {
      return new URL(referer).origin === this.options.origin;
    }
    catch {
      return false;
    }
  }

  private validateOAuthCallback(request: Request, url: URL, oauthCookieName: string): void {
    if (request.method !== 'GET') throw new SessionError(405, 'METHOD_NOT_ALLOWED');
    const state = url.searchParams.get('state');
    if (!state || state !== cookieValue(request.headers, oauthStateCookieName(oauthCookieName, state))) {
      throw new SessionError(403, 'OAUTH_STATE_INVALID');
    }
  }

  private async requestOptions(request: Request, session: SessionData | null): Promise<{ headers: Headers, body: ArrayBuffer | undefined }> {
    const headers = new Headers();
    for (const name of ['content-type', 'accept', 'accept-language', 'last-event-id', 'range', 'if-none-match']) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    // Browser Authorization, Cookie, Origin, user-agent and forwarding headers are never trusted/forwarded.
    if (session) headers.set('authorization', `Bearer ${session.accessToken}`);
    let body: ArrayBuffer | undefined;
    if (!['GET', 'HEAD'].includes(request.method)) {
      const contentLength = request.headers.get('content-length');
      if (contentLength !== null && Number(contentLength) > MAX_PROXY_BODY_BYTES) {
        try {
          await request.body?.cancel();
        }
        catch {
          // A failed cancellation must not hide the payload-size response.
        }
        throw new SessionError(413, 'PAYLOAD_TOO_LARGE');
      }
      body = await readLimitedBody(request);
    }
    return { headers, body };
  }

  private async establish(session: SessionData, manager: SessionManager): Promise<void> {
    try {
      await this.clearCurrentSession(manager);
      await manager.update(session);
    }
    catch (error) {
      await this.revokeIssuedSession(session, 'session.establish.failure');
      throw error;
    }
  }

  private async establishPendingOAuthTwoFactor(data: PendingOAuthTwoFactorSessionData, manager: SessionManager): Promise<void> {
    await this.clearCurrentSession(manager);
    await manager.update(data);
  }

  private async clearCurrentSession(manager: SessionManager): Promise<void> {
    const current = SessionSchema.safeParse(manager.data);
    if (current.success) await this.revoke(current.data);
    await manager.clear();
  }

  private applyPendingOAuthTwoFactor(path: string, body: ArrayBuffer | undefined, manager: SessionManager): ArrayBuffer | string | undefined {
    if (path !== TWO_FACTOR_LOGIN_PATH) return body;
    const pending = PendingOAuthTwoFactorSchema.safeParse(manager.data);
    return pending.success ? injectTwoFactorChallenge(body, pending.data.pendingOAuthTwoFactorChallenge) : body;
  }

  private prepareAnonymousClient(request: Request, headers: Headers, clientAddress?: string): string | undefined {
    let clientId = this.verifyAnonymousClientId(cookieValue(request.headers, this.anonymousClientCookieName));
    let cookie: string | undefined;
    if (!clientId) {
      clientId = randomUUID();
      const signature = createHmac('sha256', this.options.anonymousClientSecret).update(clientId).digest('base64url');
      cookie = `${this.anonymousClientCookieName}=${clientId}.${signature}; Path=/api/; HttpOnly; SameSite=Lax; Max-Age=${ANONYMOUS_CLIENT_COOKIE_MAX_AGE_SECONDS}${this.options.secure ? '; Secure' : ''}`;
    }
    const signedClientId = this.signClientId(clientId);
    headers.set(ANONYMOUS_CLIENT_HEADER, signedClientId);
    if (clientAddress) headers.set(CLIENT_ADDRESS_HEADER, this.signClientAddress(clientAddress));
    return cookie;
  }

  private signClientId(clientId: string): string {
    const signature = createHmac('sha256', this.options.clientIdentitySecret).update(clientId).digest('base64url');
    return `${clientId}.${signature}`;
  }

  private signClientAddress(clientAddress: string): string {
    const addressHash = createHash('sha256').update(clientAddress).digest('hex');
    const signature = createHmac('sha256', this.options.clientIdentitySecret).update(`client-address:${addressHash}`).digest('base64url');
    return `${addressHash}.${signature}`;
  }

  private verifyAnonymousClientId(value: string | undefined): string | null {
    if (!value) return null;
    const separator = value.lastIndexOf('.');
    if (separator !== 36) return null;
    const clientId = value.slice(0, separator);
    if (!this.isUuid(clientId)) return null;
    const signature = Buffer.from(value.slice(separator + 1), 'base64url');
    const expected = Buffer.from(createHmac('sha256', this.options.anonymousClientSecret).update(clientId).digest('base64url'), 'base64url');
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
    return clientId;
  }

  private async clearInvalidPendingOAuthTwoFactor(path: string, response: Response, manager: SessionManager): Promise<void> {
    if (path !== TWO_FACTOR_LOGIN_PATH) return;
    const error = z.object({ errorCode: z.string() }).safeParse(await response.clone().json().catch(() => null));
    if (error.success && ['EMAIL_VERIFICATION_REQUIRED', 'TWO_FACTOR_CHALLENGE_INVALID', 'TWO_FACTOR_LOCKED'].includes(error.data.errorCode)
      && PendingOAuthTwoFactorSchema.safeParse(manager.data).success) {
      await manager.clear();
    }
  }

  private async oauthResponse(response: Response, outgoing: Headers, oauthBegin: boolean, oauthCookieName: string): Promise<void> {
    if (oauthBegin && response.status === 302) {
      const location = outgoing.get('location');
      if (!location) throw new SessionError(502, 'OAUTH_STATE_INVALID');
      const state = new URL(location).searchParams.get('state');
      if (!state) throw new SessionError(502, 'OAUTH_STATE_INVALID');
      outgoing.append('set-cookie', this.cookie(oauthStateCookieName(oauthCookieName, state), state, 600));
    }
  }

  private async oauthCallback(request: Request, url: URL, manager: SessionManager, oauthCookieName: string, headers: Headers, anonymousClientCookie?: string): Promise<Response> {
    const outgoing = new Headers({ 'cache-control': 'private, no-store' });
    if (anonymousClientCookie) outgoing.append('set-cookie', anonymousClientCookie);
    const state = url.searchParams.get('state');
    if (state) outgoing.append('set-cookie', this.cookie(oauthStateCookieName(oauthCookieName, state), '', 0));
    let target = new URL('/login', this.options.origin);
    try {
      if (url.searchParams.has('error')) throw new SessionError(400, 'OAUTH_CANCELLED');
      headers.set('content-type', 'application/json');
      headers.set('accept-language', request.headers.get('accept-language') ?? '');
      const response = await this.upstream(url.pathname, 'POST', headers, JSON.stringify({ code: url.searchParams.get('code'), state: url.searchParams.get('state') }), request.signal);
      if (!response.ok) {
        const error = z.object({ errorCode: z.string() }).parse(await response.json());
        throw new SessionError(response.status, error.errorCode);
      }
      const callbackBody = OAuthCallbackBodySchema.parse(await response.json());
      const returnTo = callbackBody.data.returnTo;
      target = new URL(returnTo, this.options.origin);
      if (target.origin !== this.options.origin) throw new SessionError(502, 'OAUTH_CALLBACK_INVALID');
      if (callbackBody.data.requiresTwoFactor) {
        const challengeToken = callbackBody.data.twoFactorChallengeToken;
        const ttlSeconds = callbackBody.data.challengeTtlSeconds;
        if (!challengeToken || !ttlSeconds) throw new SessionError(502, 'OAUTH_CALLBACK_INVALID');
        const callback = `${target.pathname}${target.search}${target.hash}`;
        await this.establishPendingOAuthTwoFactor({
          pendingOAuthTwoFactorChallenge: challengeToken,
          ttlSeconds,
        }, manager);
        target = new URL('/login/2fa', this.options.origin);
        target.searchParams.set('callback', callback);
        target.searchParams.set('oauthChallenge', '1');
      }
      else {
        const tokens = this.tokensFromBody(callbackBody);
        await this.establish(tokens.session, manager);
      }
    }
    catch (error) {
      target = this.oauthCallbackFailure(error);
    }
    outgoing.set('location', target.toString());
    return new Response(null, { status: 302, headers: outgoing });
  }

  private oauthCallbackFailure(error: unknown): URL {
    const code = error instanceof SessionError ? error.code : 'OAUTH_LOGIN_FAILED';
    if (!(error instanceof SessionError)) {
      logger.error('OAuth callback session handling failed', {
        event: 'oauth.callback.failure',
        reason: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    const target = new URL('/login', this.options.origin);
    target.searchParams.set('error', code);
    return target;
  }

  private async loginResponse(response: Response, outgoing: Headers, manager: SessionManager): Promise<Response> {
    const json = z.looseObject({ data: z.looseObject({ requiresTwoFactor: z.boolean() }) }).parse(await response.clone().json());
    if (json.data.requiresTwoFactor) {
      await this.clearCurrentSession(manager);
      const data = Object.fromEntries(Object.entries(json.data).filter(([key]) => !['accessToken', 'refreshToken'].includes(key)));
      return Response.json({ ...json, data }, { status: response.status, headers: outgoing });
    }
    const tokens = await this.tokens(response);
    await this.establish(tokens.session, manager);
    const data = Object.fromEntries(Object.entries(tokens.body.data).filter(([key]) => !['accessToken', 'refreshToken'].includes(key)));
    return Response.json({ ...tokens.body, data }, { status: response.status, headers: outgoing });
  }

  private async authenticatedRequest(request: Request, url: URL, headers: Headers, body: ArrayBuffer | string | undefined, manager: SessionManager, session: SessionData | null, canRefresh: boolean): Promise<Response> {
    const isEventStream = request.headers.get('accept')?.toLowerCase().includes('text/event-stream') === true;
    const requestTimeoutMs = url.pathname.toLowerCase() === FAQ_CHAT_PATH ? FAQ_CHAT_REQUEST_TIMEOUT_MS : DEFAULT_UPSTREAM_REQUEST_TIMEOUT_MS;
    if (session && canRefresh && isEventStream && getAccessTokenExpiresAt(session.accessToken) <= Date.now() + 1_000) {
      session = await this.refresh(session, manager);
      headers.set('authorization', `Bearer ${session.accessToken}`);
    }
    const requestSignal = () => session && canRefresh && isEventStream
      ? AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, Math.min(SSE_MAX_CONNECTION_MS, getAccessTokenExpiresAt(session.accessToken) - Date.now() - 1_000)))])
      : request.signal;
    const eventStreamDeadline = () => session && canRefresh
      ? Math.min(Date.now() + SSE_MAX_CONNECTION_MS, getAccessTokenExpiresAt(session.accessToken) - 1_000)
      : Date.now() + SSE_MAX_CONNECTION_MS;
    let response = await this.upstream(url.pathname + url.search, request.method, headers, body, requestSignal(), eventStreamDeadline(), requestTimeoutMs);
    if (response.status === 401 && session && canRefresh) {
      await discardBody(response);
      session = await this.refresh(session, manager);
      headers.set('authorization', `Bearer ${session.accessToken}`);
      response = await this.upstream(url.pathname + url.search, request.method, headers, body, requestSignal(), eventStreamDeadline(), requestTimeoutMs);
      if (response.status === 401) {
        await this.revokeIssuedSession(session, 'session.refresh.rejected');
        await manager.clear();
      }
    }
    return response;
  }

  private async forward(request: Request, manager: SessionManager, clientAddress?: string): Promise<Response> {
    const url = new URL(request.url);
    const { url: upstreamUrl, path } = normalizeUpstreamPath(url, this.options.backend);
    const oauthMatch = /^\/api\/v1\/auth\/oauth\/([^/]+)(\/callback)?$/.exec(path);
    const oauthCallback = Boolean(oauthMatch?.[2]);
    const oauthBegin = Boolean(oauthMatch && !oauthCallback && oauthMatch[1] !== 'providers');
    const oauthCookieName = `${this.cookieName}_oauth`;
    this.validate(request, url, path, oauthBegin, oauthCallback, oauthCookieName);
    const session = await this.getSession(manager);
    if (path === REFRESH_PATH) {
      if (!session) throw new SessionError(401, 'AUTHENTICATION_REQUIRED');
      return this.refreshResponse(manager, session);
    }

    if (oauthCallback) {
      const headers = new Headers();
      const anonymousClientCookie = this.prepareAnonymousClient(request, headers, clientAddress);
      return this.oauthCallback(request, upstreamUrl, manager, oauthCookieName, headers, anonymousClientCookie);
    }

    const { headers, body: requestBody } = await this.requestOptions(request, session);
    const body = this.applyPendingOAuthTwoFactor(path, requestBody, manager);
    if (path === LOGOUT_PATH) {
      if (session) {
        try {
          await this.revoke(session);
        }
        finally {
          await manager.clear();
        }
      }
      else {
        await manager.clear();
      }
      return Response.json({ data: {} }, { headers: { 'cache-control': 'no-store' } });
    }

    const anonymousClientCookie = this.prepareAnonymousClient(request, headers, clientAddress);
    const response = await this.authenticatedRequest(request, upstreamUrl, headers, body, manager, session, !LOGIN_PATHS.includes(path) && !oauthMatch);
    await this.clearInvalidPendingOAuthTwoFactor(path, response, manager);
    const outgoing = new Headers(response.headers);
    for (const name of ['set-cookie', 'content-length', 'content-encoding', 'connection', 'transfer-encoding']) outgoing.delete(name);
    outgoing.set('cache-control', 'private, no-store');

    await this.oauthResponse(response, outgoing, oauthBegin, oauthCookieName);
    if (anonymousClientCookie) outgoing.append('set-cookie', anonymousClientCookie);
    if (LOGIN_PATHS.includes(path) && response.ok) return this.loginResponse(response, outgoing, manager);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: outgoing });
  }

  private async refreshResponse(manager: SessionManager, session: SessionData): Promise<Response> {
    await this.refresh(session, manager);
    return Response.json({ data: {} }, { headers: { 'cache-control': 'no-store' } });
  }

  private async getSession(manager: SessionManager): Promise<SessionData | null> {
    const parsed = SessionSchema.safeParse(manager.data);
    if (parsed.success) return parsed.data;
    if (PendingOAuthTwoFactorSchema.safeParse(manager.data).success) return null;
    if (Object.keys(manager.data).length > 0) await manager.clear();
    return null;
  }

  private isUuid(value: string): boolean {
    return value.length === 36
      && value.split('-').length === 5
      && [...value].every((character, index) => index === 8 || index === 13 || index === 18 || index === 23
        ? character === '-'
        : /^[\da-f]$/i.test(character));
  }
}

function decodeJwtPayload(token: string): unknown {
  try {
    const [, payload] = token.split('.');
    if (!payload) throw new Error('Invalid JWT');
    return JSON.parse(Buffer.from(payload, 'base64url').toString());
  }
  catch {
    throw new SessionError(401, 'AUTHENTICATION_REQUIRED');
  }
}

function getAccessTokenExpiresAt(token: string): number {
  try {
    return AccessTokenClaimsSchema.parse(decodeJwtPayload(token)).exp * 1_000;
  }
  catch {
    // Treat malformed stored access tokens as expired so the refresh path can repair the session.
    return 0;
  }
}

function injectTwoFactorChallenge(body: ArrayBuffer | undefined, challengeToken: string): string {
  if (!body) throw new SessionError(400, 'INVALID_REQUEST');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(body));
  }
  catch {
    return new TextDecoder().decode(body);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Reflect.get(value, 'twoFactorChallengeToken') !== OAUTH_SESSION_CHALLENGE_SENTINEL) {
    return new TextDecoder().decode(body);
  }
  return JSON.stringify({ ...value, twoFactorChallengeToken: challengeToken });
}

async function readLimitedBody(request: Request): Promise<ArrayBuffer | undefined> {
  const reader = request.body?.getReader();
  if (!reader) return undefined;

  const timeoutSignal = AbortSignal.timeout(MAX_PROXY_BODY_READ_MS);
  const signal = AbortSignal.any([request.signal, timeoutSignal]);
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new SessionError(
          timeoutSignal.aborted ? 408 : 400,
          timeoutSignal.aborted ? 'REQUEST_BODY_TIMEOUT' : 'REQUEST_ABORTED',
        ));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await Promise.race([reader.read(), aborted]);
      }
      finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
      }
      const { done, value } = result;
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PROXY_BODY_BYTES) {
        try {
          await reader.cancel();
        }
        catch {
          // A failed cancellation must not hide the payload-size response.
        }
        throw new SessionError(413, 'PAYLOAD_TOO_LARGE');
      }
      chunks.push(value);
    }
  }
  catch (error) {
    if (signal.aborted) await reader.cancel().catch(() => undefined);
    throw error;
  }
  finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}
