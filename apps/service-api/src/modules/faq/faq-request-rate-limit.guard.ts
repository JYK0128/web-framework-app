import { createHash } from 'node:crypto';

import { CanActivate, type ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type IUserAuthService, USER_AUTH_SERVICE, verifiedUserJwtClaimsSchema } from '@pkg/server-core/auth';
import { verifySignedAnonymousClientId, verifySignedClientAddress } from '@pkg/server-core/http/rate-limit-tracker';
import { KvStore } from '@pkg/server-core/kv-store';
import type { Request, Response } from 'express';
import { jwtVerify } from 'jose';

import { SERVICE_ID } from '~/app.config';
import { env } from '~/env';

const WINDOW_MS = 60_000;
const REQUEST_LIMIT = 5;
const SOURCE_REQUEST_LIMIT = 40;
const SEARCH_REQUEST_LIMIT = 20;
const SEARCH_SOURCE_REQUEST_LIMIT = 120;
const PEER_CHAT_REQUEST_LIMIT = 60;
const PEER_SEARCH_REQUEST_LIMIT = 240;
const BLOCK_DURATION_MS = 60_000;

@Injectable()
export class FaqRequestRateLimitGuard implements CanActivate {
  constructor(
    private readonly kvStore: KvStore,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const isSemanticSearch = request.method === 'GET'
      && typeof request.query.search === 'string'
      && request.query.search.trim().length > 0;
    if (request.method !== 'GET' || isSemanticSearch) {
      const scope = isSemanticSearch ? 'search' : 'chat';
      const requestLimit = isSemanticSearch ? SEARCH_REQUEST_LIMIT : REQUEST_LIMIT;
      const sourceRequestLimit = isSemanticSearch ? SEARCH_SOURCE_REQUEST_LIMIT : SOURCE_REQUEST_LIMIT;
      await this.enforceLimit(request, response, scope, requestLimit, sourceRequestLimit);
    }
    return true;
  }

  private async enforceLimit(request: Request, response: Response, scope: 'chat' | 'search', requestLimit: number, sourceRequestLimit: number): Promise<void> {
    const clientId = this.getSignedClientId(request);
    const addressHash = verifySignedClientAddress(request.headers['x-bff-client-address'], env.BFF_CLIENT_ID_SECRET);
    const peerAddress = addressHash ?? request.socket.remoteAddress ?? 'unknown';
    const peerHash = createHash('sha256').update(peerAddress).digest('hex');
    const peerPrefix = `service-api:faq:${scope}-rate-limit:peer:${peerHash}`;
    const peerLimit = await this.kvStore.incrementWithBlock(
      `${peerPrefix}:requests`,
      `${peerPrefix}:blocked`,
      WINDOW_MS,
      scope === 'search' ? PEER_SEARCH_REQUEST_LIMIT : PEER_CHAT_REQUEST_LIMIT,
      BLOCK_DURATION_MS,
    );
    if (peerLimit.blocked) this.reject(response, peerLimit.blockedTtlMilliseconds);

    const identity = await this.getIdentity(request, clientId);
    const identityHash = createHash('sha256').update(identity).digest('hex');
    const identityPrefix = `service-api:faq:${scope}-rate-limit:identity:${identityHash}`;
    const identityLimit = await this.kvStore.incrementWithBlock(
      `${identityPrefix}:requests`,
      `${identityPrefix}:blocked`,
      WINDOW_MS,
      requestLimit,
      BLOCK_DURATION_MS,
    );

    if (identityLimit.blocked) this.reject(response, identityLimit.blockedTtlMilliseconds);

    const source = clientId ? `faq-client:${clientId}` : `peer:${request.socket.remoteAddress || 'unknown'}`;
    const sourceHash = createHash('sha256').update(source).digest('hex');
    const sourcePrefix = `service-api:faq:${scope}-rate-limit:source:${sourceHash}`;
    const sourceLimit = await this.kvStore.incrementWithBlock(
      `${sourcePrefix}:requests`,
      `${sourcePrefix}:blocked`,
      WINDOW_MS,
      sourceRequestLimit,
      BLOCK_DURATION_MS,
    );
    if (sourceLimit.blocked) this.reject(response, sourceLimit.blockedTtlMilliseconds);
  }

  private async getIdentity(request: Request, clientId: string | null): Promise<string> {
    const authorization = request.headers.authorization;
    const accessToken = authorization?.toLowerCase().startsWith('bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : undefined;
    if (accessToken) {
      let payload: Record<string, unknown> | null = null;
      try {
        const result = await jwtVerify(accessToken, new TextEncoder().encode(env.USER_JWT_SECRET), {
          issuer: SERVICE_ID,
          audience: SERVICE_ID,
          algorithms: ['HS256'],
        });
        payload = result.payload;
      }
      catch {
        // Invalid or expired credentials use the anonymous client bucket.
      }

      const claims = verifiedUserJwtClaimsSchema.safeParse(payload);
      if (claims.success && claims.data.tokenUse === 'access') {
        const principal = {
          type: 'user',
          id: claims.data.sub,
          tokenExpiresAt: claims.data.exp * 1_000,
          authVersion: claims.data.authVersion,
          roleId: claims.data.roleId,
          roleAuthVersion: claims.data.roleAuthVersion,
          roles: [],
          permissions: [],
          phoneNumberVerified: false,
          twoFactorSetupRequired: false,
          passwordExpiresAt: null,
          tokenFamilyId: claims.data.familyId,
        } satisfies Parameters<IUserAuthService['getAuthenticatedUser']>[0];
        if (await this.userAuthService.getAuthenticatedUser(principal)) return `user:${claims.data.sub}`;
      }
    }

    return clientId ? `anonymous:${clientId}` : `peer:${request.socket.remoteAddress || 'unknown'}`;
  }

  private getSignedClientId(request: Request): string | null {
    return verifySignedAnonymousClientId(request.headers['x-anonymous-client-id'], env.BFF_CLIENT_ID_SECRET);
  }

  private reject(response: Response, retryAfterMs: number): never {
    response.setHeader('Retry-After', Math.max(1, Math.ceil(retryAfterMs / 1_000)));
    throw new HttpException('Too many FAQ requests', HttpStatus.TOO_MANY_REQUESTS);
  }
}
