import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { normalizeLogError, sanitizeLogText, sanitizeLogUrl, sanitizeNormalizedLogError } from '#log-telemetry/log-normalizer';
import { LoggerService } from '#logger/logger.service';

function isEventStreamResponse(response: Response): boolean {
  const contentType = response.getHeader('content-type');
  const values = Array.isArray(contentType) ? contentType : [contentType];
  return values.some((value) => String(value ?? '').toLowerCase().includes('text/event-stream'));
}

@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  constructor(
    private readonly logger: LoggerService,
  ) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const startedAt = Date.now();
    const responseContext = response as Response & { body?: unknown };

    const originalJson = response.json.bind(response);
    response.json = function (body: unknown): Response {
      if (response.statusCode >= 400) responseContext.body = body;
      return originalJson(body);
    };

    const originalSend = response.send.bind(response);
    response.send = function (chunk: unknown): Response {
      if (response.statusCode >= 400 && responseContext.body === undefined) {
        responseContext.body = Buffer.isBuffer(chunk) ? chunk.toString('utf-8') : chunk;
      }
      return originalSend(chunk);
    };

    const originalEnd = response.end.bind(response);
    response.end = function (...args: unknown[]): Response {
      const [chunk] = args;
      if (response.statusCode >= 400 && responseContext.body === undefined && chunk !== undefined && typeof chunk !== 'function') {
        responseContext.body = Buffer.isBuffer(chunk) ? chunk.toString('utf-8') : chunk;
      }
      return Reflect.apply(originalEnd, response, args) as Response;
    } as Response['end'];

    const cleanup = () => {
      response.removeListener('finish', onFinish);
      response.removeListener('close', onClose);
      response.removeListener('error', onError);
    };
    const onFinish = () => {
      cleanup();
      if (!isEventStreamResponse(response)) this.handleComplete(request, response, startedAt, false);
    };
    const onClose = () => {
      cleanup();
      if (isEventStreamResponse(response)) return;
      if (!response.writableEnded) this.handleComplete(request, response, startedAt, true);
    };
    const onError = () => {
      cleanup();
      this.handleComplete(request, response, startedAt, true);
    };

    response.once('finish', onFinish);
    response.once('close', onClose);
    response.once('error', onError);
    next();
  }

  private handleComplete(request: Request, response: Response, startedAt: number, aborted: boolean): void {
    const duration = Date.now() - startedAt;
    const { statusCode, body: responseBody } = response as Response & { body?: unknown };
    const url = sanitizeLogUrl(request.originalUrl);
    const isError = aborted || statusCode >= 400;
    const requestContext = request as Request & { requestId?: string, rawError?: unknown };
    const errorInfo = isError ? sanitizeNormalizedLogError(normalizeLogError(requestContext.rawError, responseBody)) : null;
    let level = 'info';
    if (statusCode >= 400 && statusCode < 500) level = 'warn';
    if (statusCode >= 500 || aborted) level = 'error';

    const meta = {
      id: requestContext.requestId,
      createdAt: new Date().toISOString(),
      level,
      requestId: requestContext.requestId ?? '-',
      method: request.method,
      url,
      statusCode,
      duration,
      aborted,
      ip: request.ip || request.socket.remoteAddress || null,
      userAgent: request.get('user-agent') ? sanitizeLogText(request.get('user-agent')!, 500) : null,
      request: null,
      response: null,
      errorInfo,
    };
    const message = `${request.method} ${url} ${statusCode} (${duration}ms)${aborted ? ' [aborted]' : ''}`;

    if (isError) this.logger.error(message, meta, 'HTTP');
    else this.logger.log(message, meta, 'HTTP');
  }
}
