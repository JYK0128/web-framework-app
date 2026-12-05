import { createHash } from 'node:crypto';

import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';

import { KvStore } from '#kv-store/kv-store.service';

export const REQUEST_PEER_THROTTLE_OPTIONS = Symbol('REQUEST_PEER_THROTTLE_OPTIONS');

export interface RequestPeerThrottleOptions {
  namespace: string
  windowMilliseconds: number
  limit: number
  blockDurationMilliseconds: number
}

@Injectable()
export class RequestPeerThrottleGuard implements CanActivate {
  constructor(
    private readonly kvStore: KvStore,
    @Inject(REQUEST_PEER_THROTTLE_OPTIONS) private readonly options: RequestPeerThrottleOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    // In the production BFF topology this is the calling web service, not the visitor.
    // This guard is therefore only a coarse per-peer load ceiling; visitor limits use
    // the signed BFF client ID in the global throttler.
    const address = request.socket.remoteAddress ?? 'unknown';
    const digest = createHash('sha256').update(address).digest('hex');
    const prefix = `${this.options.namespace}:http-peer-throttle:${digest}`;
    const result = await this.kvStore.incrementWithBlock(
      `${prefix}:requests`,
      `${prefix}:blocked`,
      this.options.windowMilliseconds,
      this.options.limit,
      this.options.blockDurationMilliseconds,
    );
    if (result.blocked) {
      response.setHeader('Retry-After', Math.max(1, Math.ceil(result.blockedTtlMilliseconds / 1_000)));
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
