import { maskData, maskUrl } from '@pkg/shared';
import { ApplicationError, jsonSafeParse } from '@pkg/shared/common';

export interface NormalizedLogError {
  name: string
  code: string | null
  message: string
  details: unknown
  stack: string | null
  sql: string | null
}

const SENSITIVE_MESSAGE_KEYS = new Set([
  'password',
  'passwd',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sockettoken',
  'secret',
  'authorization',
  'cookie',
  'code',
  'state',
  'nonce',
  'codeverifier',
  'verifier',
  'email',
  'phone',
  'apikey',
  'privatekey',
  'credential',
  'authorizationcode',
  'authcode',
  'key',
  'senderkey',
]);
const SENSITIVE_MESSAGE_KEY_PARTS = [
  'password', 'passwd', 'secret', 'token', 'authorization', 'cookie', 'nonce', 'state', 'email', 'phone', 'apikey', 'privatekey', 'credential', 'verifier',
];
const NON_SENSITIVE_CODE_KEYS = new Set(['errorcode', 'statuscode', 'currencycode', 'countrycode', 'languagecode', 'codename']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringProperty(value: unknown, key: string): string | null {
  if (!isRecord(value)) return null;
  const property = value[key];
  return typeof property === 'string' ? property : null;
}

function fromStoredError(rawError: unknown): NormalizedLogError | null {
  if (!isRecord(rawError) || typeof rawError.name !== 'string' || typeof rawError.message !== 'string') return null;
  return {
    name: rawError.name,
    code: typeof rawError.code === 'string' ? rawError.code : null,
    message: rawError.message,
    details: rawError.details ?? null,
    stack: typeof rawError.stack === 'string' ? rawError.stack : null,
    sql: typeof rawError.sql === 'string' ? rawError.sql : null,
  };
}

export function sanitizeLogText(message: string, maxLength = 1_000): string {
  return String(maskData(message))
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\bBasic\s+[^\s,;]+/gi, 'Basic [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/\brt_[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/([?&])([a-zA-Z0-9_-]+)=([^&\s]*)/g, (match, separator: string, key: string) => (
      isSensitiveMessageKey(key) ? `${separator}${key}=[REDACTED]` : match
    ))
    .replace(/\b([^\s:=]+)\s*[:=]\s*[^\s,;]+/gi, (match, key: string) => (
      isSensitiveMessageKey(key) ? `${key}=[REDACTED]` : match
    ))
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, maxLength);
}

export function sanitizeLogUrl(url: string): string {
  return sanitizeLogText(maskUrl(url));
}

function isSensitiveMessageKey(key: string): boolean {
  const normalizedKey = key.toLowerCase().replace(/[-_]/g, '');
  if (NON_SENSITIVE_CODE_KEYS.has(normalizedKey)) return false;
  if (SENSITIVE_MESSAGE_KEYS.has(normalizedKey)) return true;
  return SENSITIVE_MESSAGE_KEY_PARTS.some((sensitivePart) => normalizedKey.includes(sensitivePart));
}

export function sanitizeNormalizedLogError(error: NormalizedLogError | null): NormalizedLogError | null {
  if (!error) return null;
  return {
    name: sanitizeLogText(error.name, 120),
    code: error.code ? sanitizeLogText(error.code, 120) : null,
    message: sanitizeLogText(error.message),
    details: null,
    stack: null,
    sql: null,
  };
}

function fromRawError(rawError: unknown): NormalizedLogError | null {
  if (rawError instanceof ApplicationError) {
    return {
      name: rawError.name || 'ApplicationError',
      code: rawError.code,
      message: rawError.message || rawError.code,
      details: rawError.details ?? null,
      stack: rawError.stack ?? null,
      sql: null,
    };
  }

  if (rawError instanceof Error) {
    return {
      name: rawError.name || 'Error',
      code: readStringProperty(rawError, 'code'),
      message: rawError.message,
      details: null,
      stack: rawError.stack ?? null,
      sql: readStringProperty(rawError, 'sql'),
    };
  }

  if (typeof rawError === 'string' && rawError.trim()) {
    return { name: 'Error', code: null, message: rawError, details: null, stack: null, sql: null };
  }

  return null;
}

function fromResponseBody(responseBody: unknown): NormalizedLogError | null {
  const response = typeof responseBody === 'string'
    ? jsonSafeParse<Record<string, unknown>>(responseBody)
    : responseBody;
  if (!isRecord(response)) return null;

  let code: string | null = null;
  if (typeof response.errorCode === 'string') code = response.errorCode;
  else if (typeof response.error === 'string') code = response.error;
  const message = typeof response.message === 'string' ? response.message : code;
  if (!message) return null;

  return {
    name: 'HttpError',
    code,
    message,
    details: response.details ?? null,
    stack: null,
    sql: null,
  };
}

export function normalizeLogError(rawError?: unknown, responseBody?: unknown): NormalizedLogError | null {
  return fromRawError(rawError) ?? fromStoredError(rawError) ?? fromResponseBody(responseBody);
}
