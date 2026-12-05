import { createHmac, timingSafeEqual } from 'node:crypto';

export type RateLimitRequest = Record<string, unknown>;

/** Hashes request identity so PII never appears in Redis throttle keys. */
export function createBodyIdentityRateLimitTracker(secret: string, scope: string, field: string, normalize: (value: string) => string = (value) => value.trim().toLowerCase()): (request: RateLimitRequest) => string {
  return (request) => {
    const body = request.body;
    const value: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, field) : undefined;
    const identity = typeof value === 'string' ? normalize(value) : '';
    if (!identity) return getFallbackIdentity(request, scope);
    const digest = createHmac('sha256', secret).update(`${scope}:${identity}`).digest('hex');
    return `identity:${scope}:${digest}`;
  };
}

function getFallbackIdentity(request: RateLimitRequest, scope: string): string {
  return getClientIdentity(request, scope);
}

/** Prefer the trusted BFF's visitor address so rotating a browser cookie cannot rotate the rate-limit bucket. */
export function createAnonymousClientRateLimitTracker(secret: string): (request: RateLimitRequest) => string {
  return (request) => {
    const headers = request.headers;
    const signedAddress = typeof headers === 'object' && headers !== null
      ? Reflect.get(headers, 'x-bff-client-address') as unknown
      : undefined;
    const addressHash = verifySignedClientAddress(signedAddress, secret);
    if (addressHash) return `visitor:${addressHash}`;

    const value = typeof headers === 'object' && headers !== null
      ? Reflect.get(headers, 'x-anonymous-client-id') as unknown
      : undefined;
    const clientId = verifySignedAnonymousClientId(value, secret);
    return clientId ? `anonymous:${clientId}` : getPeerIdentity(request);
  };
}

export function verifySignedAnonymousClientId(value: unknown, secret: string): string | null {
  if (typeof value !== 'string') return null;
  const separator = value.lastIndexOf('.');
  if (separator !== 36) return null;
  const clientId = value.slice(0, separator);
  if (!isUuid(clientId)) return null;
  const signature = Buffer.from(value.slice(separator + 1), 'base64url');
  const expected = createHmac('sha256', secret).update(clientId).digest();
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
  return clientId;
}

/** Returns a signed digest of the address attached by the trusted web server. */
export function verifySignedClientAddress(value: unknown, secret: string): string | null {
  if (typeof value !== 'string') return null;
  const separator = value.lastIndexOf('.');
  if (separator !== 64) return null;
  const addressHash = value.slice(0, separator);
  if (!/^[\da-f]{64}$/iu.test(addressHash)) return null;
  const signature = Buffer.from(value.slice(separator + 1), 'base64url');
  const expected = createHmac('sha256', secret).update(`client-address:${addressHash}`).digest();
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
  return addressHash;
}

function getClientIdentity(request: RateLimitRequest, scope?: string): string {
  const prefix = scope ? `${scope}:` : '';
  return getPeerIdentity(request, prefix);
}

function getPeerIdentity(request: RateLimitRequest, prefix = ''): string {
  const socket = request.socket;
  const remoteAddress = typeof socket === 'object' && socket !== null ? Reflect.get(socket, 'remoteAddress') as unknown : undefined;
  return `ip:${prefix}${typeof remoteAddress === 'string' && remoteAddress ? remoteAddress : 'unknown'}`;
}

function isUuid(value: string): boolean {
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(value);
}
