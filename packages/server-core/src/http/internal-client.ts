import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';
import axios from 'axios';

import { MACHINE_AUTH_ISSUER, MACHINE_CONNECTION, type MachineAuthIssuer, type MachineConnection } from '#core/auth/machine/machine-auth.interface';
import { RequestContext } from '#http/contexts/request.context';
import { createExternalHttpClient } from '#http/external-http-client';

const INTERNAL_CLIENT_TIMEOUT_MS = 10_000;
const INTERNAL_CLIENT_MAX_BODY_BYTES = 10 * 1024 * 1024;

interface InternalApiResponse<T> {
  data: T
}

@Injectable()
export class InternalClient {
  private readonly client = createExternalHttpClient({
    timeout: INTERNAL_CLIENT_TIMEOUT_MS,
    maxContentLength: INTERNAL_CLIENT_MAX_BODY_BYTES,
    maxBodyLength: INTERNAL_CLIENT_MAX_BODY_BYTES,
  });

  private readonly logger = new Logger(InternalClient.name);

  constructor(
    @Inject(MACHINE_AUTH_ISSUER) private readonly authIssuer: MachineAuthIssuer,
    private readonly requestContext: RequestContext,
    @Inject(MACHINE_CONNECTION) private readonly connection: MachineConnection,
  ) {}

  async fetch<T>(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown } = {}): Promise<T> {
    const credential = await this.issueCredential();
    const url = this.targetUrl(path);
    try {
      const response = await this.client.request<InternalApiResponse<T>>({
        url,
        method: options.method ?? 'GET',
        headers: { ...this.authHeaders(credential), 'Content-Type': 'application/json', ...this.forwardedHeaders() },
        ...(options.body === undefined ? {} : { data: options.body }),
      });
      if (!isSuccessful(response.status)) throw upstreamError(response.status, response.data);
      return response.data.data;
    }
    catch (error: unknown) {
      this.throwNetworkError(error, url);
    }
  }

  async upload(path: string, body: Buffer, contentType: string): Promise<void> {
    const credential = await this.issueCredential();
    const url = this.targetUrl(path);
    try {
      const response = await this.client.request({
        url,
        method: 'PUT',
        headers: { ...this.authHeaders(credential), 'Content-Type': contentType, ...this.forwardedHeaders() },
        data: body,
      });
      if (!isSuccessful(response.status)) throw upstreamError(response.status, response.data);
    }
    catch (error: unknown) {
      this.throwNetworkError(error, url);
    }
  }

  async download(path: string): Promise<{ body: Buffer, contentType: string }> {
    const credential = await this.issueCredential();
    const url = this.targetUrl(path);
    try {
      const response = await this.client.get<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        headers: { ...this.authHeaders(credential), ...this.forwardedHeaders() },
      });
      if (!isSuccessful(response.status)) throw upstreamError(response.status, response.data);
      const contentType = response.headers['content-type'];
      return { body: Buffer.from(response.data), contentType: typeof contentType === 'string' ? contentType : 'application/octet-stream' };
    }
    catch (error: unknown) {
      this.throwNetworkError(error, url);
    }
  }

  private authHeaders(credential: Awaited<ReturnType<MachineAuthIssuer['issue']>>): Record<string, string> {
    return { Authorization: `Bearer ${credential.value}` };
  }

  private issueCredential(): Promise<Awaited<ReturnType<MachineAuthIssuer['issue']>>> {
    return this.authIssuer.issue({ targetService: this.connection.targetService });
  }

  private forwardedHeaders(): Record<string, string> {
    const requestId = this.requestContext.requestId;
    const language = this.requestContext.request?.header('accept-language');
    return { ...(requestId ? { 'x-request-id': requestId } : {}), ...(language ? { 'accept-language': language } : {}) };
  }

  private targetUrl(path: string): string {
    const relativePath = path.startsWith('/') ? path : `/${path}`;
    const queryIndex = relativePath.indexOf('?');
    const pathname = queryIndex < 0 ? relativePath : relativePath.slice(0, queryIndex);
    const pathSegments = pathname.slice(1).split('/');
    if (!pathname.startsWith('/internal/')
      || relativePath.includes('#')
      || pathname.includes('\\')
      || pathname.includes('%')
      || pathSegments.some((segment) => !segment || segment === '.' || segment === '..')) {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    }

    const target = new URL(`/api/v1${relativePath}`, this.connection.baseUrl);
    const baseOrigin = new URL(this.connection.baseUrl).origin;
    if (target.origin !== baseOrigin || !target.pathname.startsWith('/api/v1/internal/')) {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: HttpStatus.BAD_REQUEST });
    }
    return target.toString();
  }

  private throwNetworkError(error: unknown, url: string): never {
    if (error instanceof ApplicationError) throw error;
    const requestUrl = new URL(url);
    let errorType = 'UnknownError';
    if (axios.isAxiosError(error) && typeof error.code === 'string') errorType = error.code;
    else if (error instanceof Error) errorType = error.name;
    this.logger.error(`[Machine Network Failure] Failed to reach ${this.connection.targetService} at ${requestUrl.origin}${requestUrl.pathname} (${errorType})`);
    throw ApplicationError.from(error, { code: 'INTERNAL_SERVICE_UNAVAILABLE', status: HttpStatus.SERVICE_UNAVAILABLE });
  }
}

function parseResponseBody(value: unknown): unknown {
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  else if (value instanceof ArrayBuffer) value = Buffer.from(value).toString('utf8');
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  }
  catch {
    return value;
  }
}

function isSuccessful(status: number): boolean {
  return status >= 200 && status < 300;
}

function upstreamError(status: number, value: unknown): ApplicationError {
  const body = parseResponseBody(value);
  const response = isRecord(body) ? body : undefined;
  const code = typeof response?.errorCode === 'string' && response.errorCode.trim() ? response.errorCode : 'INTERNAL_SERVICE_CALL_FAILED';
  const meta = isRecord(response?.meta) ? response.meta : undefined;
  return new ApplicationError({
    code,
    status: status >= 500 || (status >= 300 && status < 400) ? HttpStatus.BAD_GATEWAY : status,
    details: code === 'INTERNAL_SERVICE_CALL_FAILED' ? undefined : response?.details,
    params: isRecord(meta?.params) ? meta.params : undefined,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
