import { Injectable, type NestMiddleware } from '@nestjs/common';
import { uuid } from '@pkg/shared/common';
import type { NextFunction, Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';

import { sanitizeLogText } from '#log-telemetry/log-normalizer';

export const REQUEST_ID_HEADER = 'x-request-id';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(private readonly cls: ClsService) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const incomingId = request.header(REQUEST_ID_HEADER)?.trim();
    const requestId = incomingId && /^[0-9A-Za-z._:-]{1,128}$/u.test(incomingId) ? incomingId : uuid();
    const userAgent = request.get('user-agent')?.trim();
    this.cls.set('requestId', requestId);
    this.cls.set('ipAddress', request.ip || request.socket.remoteAddress || null);
    this.cls.set('userAgent', userAgent ? sanitizeLogText(userAgent, 500) : null);
    (request as unknown as { requestId?: string }).requestId = requestId;
    response.setHeader(REQUEST_ID_HEADER, requestId);

    next();
  }
}
