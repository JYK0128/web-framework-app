import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApplicationError, TimeUtil, z } from '@pkg/shared/common';
import { decrypt, isEncrypted } from '@pkg/shared/server';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { Authenticator } from 'passport';
import OAuth2Strategy from 'passport-oauth2';

import { KvStore } from '#kv-store/kv-store.service';

import { ConfiguredOAuth2Strategy } from './configured-oauth2.strategy';
import type { OAuthIdentity, OAuthProtocolCompletion, OAuthProviderConfig, PublicOAuthProvider } from './oauth-provider.config';
import { OAUTH_PROVIDER_OPTIONS, type OAuthHttpRequestOptions, type OAuthProviderModuleOptions } from './oauth-provider.interface';
import { filterOAuthProviderConfigs, getOAuthProviderStrategy, isOAuthProviderId } from './oauth-provider.registry';
import { getOAuthProviderConfigurationIssues } from './oauth-provider-validation';
import { readOAuthResponseText } from './oauth-response';
import { isPublicAddress } from './public-host-lookup';

interface OAuthStateRecord {
  providerId: string
  callbackUrl: string
  returnTo: string
  configurationHash: string
  nonce?: string
}

interface OAuthStateEntry extends OAuthStateRecord {
  codeVerifier: string
}

const oauthStateRecordSchema = z.object({
  providerId: z.string(),
  callbackUrl: z.string(),
  returnTo: z.string(),
  configurationHash: z.string(),
  nonce: z.string().optional(),
});

interface PassportOAuthUser {
  params: Record<string, unknown>
  profile: Record<string, unknown>
}

const REMOTE_JWKS_CACHE = new Map<string, { url: string, jwks: ReturnType<typeof createRemoteJWKSet> }>();

@Injectable()
export class OAuthProviderService {
  constructor(
    private readonly kvStore: KvStore,
    @Inject(OAUTH_PROVIDER_OPTIONS) private readonly options: OAuthProviderModuleOptions,
  ) {}

  listProviders(providers: Record<string, OAuthProviderConfig>): PublicOAuthProvider[] {
    return Object.entries(filterOAuthProviderConfigs(providers))
      .filter(([, config]) => this.isUsable(config))
      .map(([id, rawConfig]) => {
        const config = rawConfig;
        return {
          id,
          name: config.name?.trim() || id,
          ...(config.iconUrl ? { iconUrl: config.iconUrl } : {}),
          ...(config.brandColor ? { brandColor: config.brandColor } : {}),
          ...(config.brandTextColor ? { brandTextColor: config.brandTextColor } : {}),
        };
      });
  }

  async begin(
    request: ExpressRequest,
    response: ExpressResponse,
    providerId: string,
    providers: Record<string, OAuthProviderConfig>,
    callbackUrl: string,
    returnTo: string,
  ): Promise<void> {
    const provider = this.getProvider(providerId, providers);
    if (!this.isUsable(provider)) throw new ApplicationError({ code: 'OAUTH_PROVIDER_UNAVAILABLE', status: HttpStatus.NOT_FOUND });
    const nonce = provider.idTokenOnly ? randomBytes(32).toString('base64url') : undefined;
    const strategy = this.createStrategy(providerId, provider, callbackUrl, returnTo, nonce);
    try {
      await this.runRedirect(strategy, request, response);
    }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw ApplicationError.from(error, { code: 'OAUTH_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
    }
  }

  async complete(
    request: ExpressRequest,
    response: ExpressResponse,
    providerId: string,
    providers: Record<string, OAuthProviderConfig>,
    callbackUrl: string,
  ): Promise<OAuthProtocolCompletion> {
    const body = asRecord(request.body);
    const code = body.code;
    const incomingState = body.state;
    if (typeof code !== 'string' || !code.trim() || typeof incomingState !== 'string' || !incomingState.trim()) {
      throw new ApplicationError({ code: 'OAUTH_CALLBACK_INVALID', status: HttpStatus.BAD_REQUEST });
    }
    const provider = this.getProvider(providerId, providers);
    if (!this.isUsable(provider)) throw new ApplicationError({ code: 'OAUTH_PROVIDER_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
    const strategy = this.createStrategy(providerId, provider, callbackUrl, '', undefined);
    let result: { user: PassportOAuthUser, state: unknown };
    try {
      result = await this.runCallback(strategy, request, response, incomingState);
    }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw ApplicationError.from(error, { code: 'OAUTH_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
    }
    const { user, state } = result;
    const parsedState = oauthStateRecordSchema.safeParse(state);
    if (!parsedState.success
      || parsedState.data.providerId !== providerId
      || parsedState.data.callbackUrl !== callbackUrl
      || parsedState.data.configurationHash !== getProviderConfigurationHash(provider)) {
      throw new ApplicationError({ code: 'OAUTH_STATE_INVALID', status: HttpStatus.BAD_REQUEST });
    }
    const record = parsedState.data;
    const identity = await this.getIdentity(providerId, provider, user, record);
    return { identity, returnTo: record.returnTo };
  }

  private createStrategy(providerId: string, provider: OAuthProviderConfig, callbackUrl: string, returnTo: string, nonce: string | undefined): OAuth2Strategy {
    const clientSecret = provider.clientSecret!;
    if (!isEncrypted(clientSecret)) throw new ApplicationError({ code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE });
    const secret = decryptOAuthClientSecret(clientSecret, this.options.encryptionKey);
    const strategy = new ConfiguredOAuth2Strategy({
      authorizationURL: provider.authorizeUrl!,
      tokenURL: provider.tokenUrl!,
      clientID: provider.clientId!,
      clientSecret: secret,
      callbackURL: callbackUrl,
      scope: provider.scope?.trim() || undefined,
      passReqToCallback: false,
      state: true,
      pkce: true,
      skipUserProfile: provider.idTokenOnly === true,
      store: this.createStateStore(providerId, callbackUrl, returnTo, nonce, getProviderConfigurationHash(provider)),
    }, (accessToken, _refreshToken, params, profile, done) => {
      const tokenParams = asRecord(params);
      const hasIdToken = typeof tokenParams.id_token === 'string' && tokenParams.id_token.length > 0;
      if (provider.idTokenOnly ? !hasIdToken : !accessToken) {
        done(new ApplicationError({ code: 'OAUTH_TOKEN_EXCHANGE_FAILED', status: HttpStatus.BAD_GATEWAY }));
        return;
      }
      done(null, { params: tokenParams, profile: asRecord(profile) } satisfies PassportOAuthUser);
    }, {
      request: (url, init, requestOptions) => this.request(url, init, requestOptions),
      requestTimeoutMs: this.options.requestTimeoutMs,
      preventRedirects: this.options.preventRedirects,
      tokenUrl: provider.tokenUrl!,
      tokenAuthMethod: provider.tokenAuthMethod,
      idTokenOnly: provider.idTokenOnly === true,
      clientId: provider.clientId!,
      clientSecret: secret,
    });

    strategy.authorizationParams = () => nonce ? { nonce } : {};
    strategy.tokenParams = (authOptions: { state?: string }) => getOAuthProviderStrategy(providerId)?.includeStateInTokenRequest && authOptions.state
      ? { state: authOptions.state }
      : {};
    strategy.userProfile = (accessToken, done) => {
      if (!provider.userInfoUrl) {
        done(new ApplicationError({ code: 'OAUTH_USERINFO_UNAVAILABLE', status: HttpStatus.BAD_GATEWAY }));
        return;
      }
      void this.fetchJson(provider.userInfoUrl, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      }).then((profile) => done(null, profile), (error: unknown) => done(error));
    };

    return strategy;
  }

  private createStateStore(providerId: string, callbackUrl: string, returnTo: string, nonce: string | undefined, configurationHash: string): OAuth2Strategy.StateStore {
    const store = {
      store: (_request: ExpressRequest, verifier: string, _state: unknown, metadata: { callbackURL?: string }, done: (error: Error | null, state?: string) => void) => {
        if (!metadata.callbackURL || metadata.callbackURL !== callbackUrl) {
          done(new Error('OAuth callback URL is not configured'));
          return;
        }
        const state = randomBytes(32).toString('base64url');
        const key = oauthStateKey(this.options.namespace, hash(state));
        const record: OAuthStateEntry = { providerId, callbackUrl: metadata.callbackURL, returnTo, configurationHash, codeVerifier: verifier, ...(nonce ? { nonce } : {}) };
        void this.kvStore.set(key, record, TimeUtil.s.minute(this.options.stateTtlMinutes)).then(() => done(null, state), (error: unknown) => done(asError(error)));
      },
      verify: (_request: ExpressRequest, receivedState: string, metadata: { callbackURL?: string }, done: (error: Error | null, verifier?: string | false, state?: OAuthStateRecord) => void) => {
        if (!receivedState || !metadata.callbackURL || metadata.callbackURL !== callbackUrl) {
          done(new ApplicationError({ code: 'OAUTH_STATE_INVALID', status: HttpStatus.BAD_REQUEST }));
          return;
        }
        void this.kvStore.getAndDelete<OAuthStateEntry>(oauthStateKey(this.options.namespace, hash(receivedState)))
          .then((record) => {
            if (!record
              || record.providerId !== providerId
              || record.callbackUrl !== metadata.callbackURL
              || record.configurationHash !== configurationHash) {
              done(new ApplicationError({ code: 'OAUTH_STATE_INVALID', status: HttpStatus.BAD_REQUEST }));
              return;
            }
            const { codeVerifier, ...stateContext } = record;
            done(null, codeVerifier, stateContext);
          }, (error: unknown) => done(asError(error)));
      },
    };
    return store as unknown as OAuth2Strategy.StateStore;
  }

  private async runRedirect(strategy: OAuth2Strategy, request: ExpressRequest, response: ExpressResponse): Promise<void> {
    const authenticator = new Authenticator();
    authenticator.use(strategy);
    const middleware = authenticator.authenticate(strategy.name, { session: false }) as OAuthMiddleware;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        response.off('finish', onFinish);
        response.off('close', onClose);
      };
      const onFinish = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        if (response.writableEnded) resolve();
        else reject(new Error('OAuth redirect response closed before completion'));
      };
      response.once('finish', onFinish);
      response.once('close', onClose);
      middleware(request, response, (error?: unknown) => {
        cleanup();
        reject(asError(error ?? new ApplicationError({ code: 'OAUTH_LOGIN_FAILED', status: HttpStatus.BAD_GATEWAY })));
      });
    });
  }

  private async runCallback(strategy: OAuth2Strategy, request: ExpressRequest, response: ExpressResponse, state: string): Promise<{ user: PassportOAuthUser, state: unknown }> {
    const authenticator = new Authenticator();
    authenticator.use(strategy);
    return new Promise<{ user: PassportOAuthUser, state: unknown }>((resolve, reject) => {
      const callback = (error: unknown, user?: PassportOAuthUser | false | null, info?: { state?: unknown }) => {
        if (error) reject(asError(error));
        else if (!user) reject(new ApplicationError({ code: 'OAUTH_LOGIN_FAILED', status: HttpStatus.BAD_GATEWAY }));
        else resolve({ user, state: info?.state });
      };
      const callbackMiddleware = authenticator.authenticate(strategy.name, { session: false, state }, callback) as OAuthMiddleware;
      callbackMiddleware(request, response, (error?: unknown) => reject(asError(error ?? new ApplicationError({ code: 'OAUTH_LOGIN_FAILED', status: HttpStatus.BAD_GATEWAY }))));
    });
  }

  private async getIdentity(providerId: string, provider: OAuthProviderConfig, user: PassportOAuthUser, state: OAuthStateRecord): Promise<OAuthIdentity> {
    if (provider.idTokenOnly) {
      const idToken = user.params.id_token;
      if (typeof idToken !== 'string' || !idToken) {
        throw new ApplicationError({ code: 'OAUTH_TOKEN_EXCHANGE_FAILED', status: HttpStatus.BAD_GATEWAY });
      }
      return this.verifyIdTokenIdentity(idToken, providerId, provider, state.nonce);
    }
    return normalizeOAuthIdentity(user.profile, providerId, provider);
  }

  private async verifyIdTokenIdentity(idToken: string, providerId: string, provider: OAuthProviderConfig, nonce?: string): Promise<OAuthIdentity> {
    try {
      const jwksUrl = provider.jwksUrl!;
      const cached = REMOTE_JWKS_CACHE.get(providerId);
      let jwks = cached?.url === jwksUrl ? cached.jwks : undefined;
      if (!jwks) {
        jwks = createRemoteJWKSet(new URL(jwksUrl), {
          timeoutDuration: this.options.requestTimeoutMs,
          [customFetch]: async (url, { headers, signal }) => this.request(url, {
            method: 'GET',
            headers: Object.fromEntries(headers.entries()),
            signal,
          }).then(async (response) => {
            const text = await readOAuthResponseText(response);
            const headers = new Headers(response.headers);
            headers.delete('content-encoding');
            headers.delete('content-length');
            headers.delete('transfer-encoding');
            const body = [204, 205, 304].includes(response.status) ? null : text;
            return new Response(body, { status: response.status, statusText: response.statusText, headers });
          }),
        });
        REMOTE_JWKS_CACHE.set(providerId, { url: jwksUrl, jwks });
      }
      const verified = await jwtVerify(idToken, jwks, {
        issuer: provider.issuer,
        audience: provider.clientId,
        algorithms: ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'],
      });
      const payload = verified.payload;
      const clientId = provider.clientId!;
      const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      const issuedAt = payload.iat;
      const subject = payload.sub;
      if (
        typeof payload.exp !== 'number'
        || !Number.isFinite(payload.exp)
        || typeof issuedAt !== 'number'
        || !Number.isFinite(issuedAt)
        || issuedAt > Date.now() / 1000 + 60
        || payload.exp <= issuedAt
        || typeof subject !== 'string'
        || !subject.trim()
        || !audiences.includes(clientId)
        || (audiences.length > 1 && payload.azp !== clientId)
        || (payload.azp !== undefined && payload.azp !== clientId)
        || !nonce
        || payload.nonce !== nonce
      ) {
        throw new ApplicationError({ code: 'OAUTH_ID_TOKEN_INVALID', status: HttpStatus.BAD_GATEWAY });
      }
      return normalizeOAuthIdentity(verified.payload, providerId, provider);
    }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw ApplicationError.from(error, { code: 'OAUTH_ID_TOKEN_INVALID', status: HttpStatus.BAD_GATEWAY });
    }
  }

  private async fetchJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    try {
      const response = await this.request(url, init);
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel();
        throw new ApplicationError({ code: 'OAUTH_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
      }
      const body: unknown = JSON.parse(await readOAuthResponseText(response));
      if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
      throw new ApplicationError({ code: 'OAUTH_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'OAUTH_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
    }
  }

  private getProvider(providerId: string, providers: Record<string, OAuthProviderConfig>): OAuthProviderConfig {
    if (!/^[a-z0-9_-]{1,64}$/u.test(providerId) || !isOAuthProviderId(providerId)) throw new ApplicationError({ code: 'OAUTH_PROVIDER_UNAVAILABLE', status: HttpStatus.NOT_FOUND });
    const provider: unknown = providers[providerId];
    if (!isRecord(provider)) throw new ApplicationError({ code: 'OAUTH_PROVIDER_UNAVAILABLE', status: HttpStatus.NOT_FOUND });
    return provider;
  }

  private isUsable(config: unknown): config is OAuthProviderConfig {
    if (!isRecord(config)) return false;
    return config.enabled === true && getOAuthProviderConfigurationIssues(config, this.options.allowHttp).length === 0;
  }

  private request(url: string | URL, init: RequestInit, requestOptions?: OAuthHttpRequestOptions): Promise<globalThis.Response> {
    const parsedUrl = new URL(url);
    const hostname = parsedUrl.hostname.replace(/^\[|\]$/gu, '');
    if (isIP(hostname) && !isPublicAddress(hostname)) {
      throw new ApplicationError({ code: 'OAUTH_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
    }
    const signal = init.signal ?? AbortSignal.timeout(this.options.requestTimeoutMs);
    return this.options.httpRequest(url, { ...init, signal }, {
      preventRedirects: requestOptions?.preventRedirects ?? this.options.preventRedirects,
    });
  }
}

type OAuthMiddleware = (request: ExpressRequest, response: ExpressResponse, next: (error?: unknown) => void) => void;

function normalizeOAuthIdentity(payload: Record<string, unknown>, providerId: string, config: OAuthProviderConfig): OAuthIdentity {
  const strategy = getOAuthProviderStrategy(providerId);
  if (!strategy) throw new ApplicationError({ code: 'OAUTH_PROVIDER_UNAVAILABLE', status: HttpStatus.NOT_FOUND });
  return strategy.normalizeIdentity(payload, config);
}

function oauthStateKey(namespace: string, value: string): string {
  return `${namespace}:auth_oauth_state:${value}`;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function getProviderConfigurationHash(provider: OAuthProviderConfig): string {
  return hash(JSON.stringify([
    provider.clientId,
    provider.clientSecret,
    provider.authorizeUrl,
    provider.tokenUrl,
    provider.userInfoUrl,
    provider.scope?.trim() || undefined,
    provider.tokenAuthMethod,
    provider.idTokenOnly === true,
    provider.jwksUrl,
    provider.issuer,
    provider.userIdPath,
    provider.emailPath,
    provider.namePath,
    provider.emailVerifiedPath,
  ]));
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('OAuth provider operation failed');
}

function decryptOAuthClientSecret(value: string, key: string): string {
  try {
    return decrypt(value, key);
  }
  catch (error) {
    throw ApplicationError.from(error, { code: 'SYSTEM_CONFIG_INVALID', status: HttpStatus.SERVICE_UNAVAILABLE });
  }
}
