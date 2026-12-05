import { Inject, Injectable, type LoggerService as OriginLoggerService } from '@nestjs/common';
import { createLogger } from '@pkg/shared/common';

import { sanitizeLogText } from '#log-telemetry/log-normalizer';

export const LOGGER_MODULE_OPTIONS = Symbol('LOGGER_MODULE_OPTIONS');

export interface LoggerModuleOptions {
  appName: string
}

const SENSITIVE_METADATA_KEY_PARTS = ['password', 'passwd', 'secret', 'token', 'authorization', 'cookie', 'nonce', 'state', 'email', 'phone', 'apikey', 'privatekey', 'credential', 'verifier', 'code'];
const NON_SENSITIVE_METADATA_KEYS = new Set(['errorcode', 'statuscode', 'currencycode', 'countrycode', 'languagecode', 'codename']);
const SENSITIVE_PAYLOAD_KEYS = new Set(['body', 'request', 'response', 'requestbody', 'responsebody', 'payload', 'headers', 'cookies', 'variables', 'formdata']);

function isSensitiveMetadataKey(key: string): boolean {
  const normalizedKey = key.toLowerCase().replace(/[-_]/g, '');
  return !NON_SENSITIVE_METADATA_KEYS.has(normalizedKey)
    && (normalizedKey.endsWith('key') || SENSITIVE_METADATA_KEY_PARTS.some((part) => normalizedKey.includes(part)));
}

function sanitizeMetadata(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === 'string') return sanitizeLogText(value);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) {
    return {
      name: sanitizeLogText(value.name, 120),
      message: sanitizeLogText(value.message),
    };
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 8) return '[Truncated]';
  if (value instanceof ArrayBuffer) return `[Binary data: ${value.byteLength} bytes]`;
  if (ArrayBuffer.isView(value)) return `[Binary data: ${value.byteLength} bytes]`;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    const sanitized = value.map((item) => sanitizeMetadata(item, seen, depth + 1));
    seen.delete(value);
    return sanitized;
  }
  if (value instanceof Date) {
    seen.delete(value);
    return Number.isNaN(value.getTime()) ? '[Invalid Date]' : value.toISOString();
  }

  if (value instanceof URLSearchParams) {
    seen.delete(value);
    return sanitizeLogText(value.toString());
  }

  const sanitized = Object.fromEntries(Object.entries(value).map(([key, item]) => [
    sanitizeLogText(key, 120),
    isSensitiveMetadataKey(key) || SENSITIVE_PAYLOAD_KEYS.has(key.toLowerCase().replace(/[-_]/g, ''))
      ? '[REDACTED]'
      : sanitizeMetadata(item, seen, depth + 1),
  ]));
  seen.delete(value);
  return sanitized;
}

@Injectable()
export class LoggerService implements OriginLoggerService {
  private readonly consola: ReturnType<typeof createLogger>;

  constructor(
    @Inject(LOGGER_MODULE_OPTIONS)
    options: LoggerModuleOptions,
  ) {
    this.consola = createLogger(options.appName);
  }

  log(message: unknown, ...optionalParams: unknown[]): void {
    const context = this.extractContext(optionalParams);
    const logger = context ? this.consola.withTag(sanitizeLogText(context, 120)) : this.consola;
    const safeMessage = sanitizeLogText(String(message));
    const safeParams = optionalParams.map((param) => sanitizeMetadata(param));

    if (safeParams.length > 0) {
      logger.info(safeMessage, ...safeParams);
    }
    else {
      logger.info(safeMessage);
    }
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    const context = this.extractContext(optionalParams);
    const logger = context ? this.consola.withTag(sanitizeLogText(context, 120)) : this.consola;
    const safeMessage = sanitizeLogText(String(message));
    const safeParams = optionalParams.map((param) => sanitizeMetadata(param));

    if (safeParams.length > 0) {
      logger.error(safeMessage, ...safeParams);
    }
    else {
      logger.error(safeMessage);
    }
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    const context = this.extractContext(optionalParams);
    const logger = context ? this.consola.withTag(sanitizeLogText(context, 120)) : this.consola;
    const safeMessage = sanitizeLogText(String(message));
    const safeParams = optionalParams.map((param) => sanitizeMetadata(param));

    if (safeParams.length > 0) {
      logger.warn(safeMessage, ...safeParams);
    }
    else {
      logger.warn(safeMessage);
    }
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    const context = this.extractContext(optionalParams);
    const logger = context ? this.consola.withTag(sanitizeLogText(context, 120)) : this.consola;
    const safeMessage = sanitizeLogText(String(message));
    const safeParams = optionalParams.map((param) => sanitizeMetadata(param));

    if (safeParams.length > 0) {
      logger.debug(safeMessage, ...safeParams);
    }
    else {
      logger.debug(safeMessage);
    }
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    const context = this.extractContext(optionalParams);
    const logger = context ? this.consola.withTag(sanitizeLogText(context, 120)) : this.consola;
    const safeMessage = sanitizeLogText(String(message));
    const safeParams = optionalParams.map((param) => sanitizeMetadata(param));

    if (safeParams.length > 0) {
      logger.trace(safeMessage, ...safeParams);
    }
    else {
      logger.trace(safeMessage);
    }
  }

  private extractContext(params: unknown[]): string | undefined {
    const last = params.at(-1);
    if (typeof last === 'string') {
      params.pop();
      return last;
    }
    return undefined;
  }
}
