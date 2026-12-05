import { HttpStatus } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';

import type { OAuthIdentity, OAuthProviderConfig } from './oauth-provider.config';

export const OAUTH_PROVIDER_IDS = [
  'google',
  'kakao',
  'naver',
  'github',
  'apple',
  'microsoft',
  'discord',
  'line',
  'facebook',
  'instagram',
  'x',
] as const;

const MAX_PROVIDER_ACCOUNT_ID_LENGTH = 255;

export type OAuthProviderId = (typeof OAUTH_PROVIDER_IDS)[number];

export interface OAuthProviderStrategy {
  includeStateInTokenRequest?: boolean
  normalizeIdentity: (payload: Record<string, unknown>, config: OAuthProviderConfig) => OAuthIdentity
}

const genericStrategy: OAuthProviderStrategy = {
  normalizeIdentity: (payload, config) => normalizeGenericIdentity(payload, config),
};

const kakaoStrategy: OAuthProviderStrategy = {
  normalizeIdentity: (payload, config) => {
    const kakaoAccount = asRecord(payload.kakao_account);
    return normalizeGenericIdentity(payload, config, kakaoAccount.is_email_valid === true && kakaoAccount.is_email_verified === true);
  },
};

const naverStrategy: OAuthProviderStrategy = {
  includeStateInTokenRequest: true,
  normalizeIdentity: (payload, config) => normalizeGenericIdentity(payload, config),
};

const providerStrategies: Record<OAuthProviderId, OAuthProviderStrategy> = {
  google: genericStrategy,
  kakao: kakaoStrategy,
  naver: naverStrategy,
  github: genericStrategy,
  apple: genericStrategy,
  microsoft: genericStrategy,
  discord: genericStrategy,
  line: genericStrategy,
  facebook: genericStrategy,
  instagram: genericStrategy,
  x: genericStrategy,
};

export function isOAuthProviderId(providerId: string): providerId is OAuthProviderId {
  return OAUTH_PROVIDER_IDS.some((id) => id === providerId);
}

export function filterOAuthProviderConfigs<T>(providers: Record<string, T>): Partial<Record<OAuthProviderId, T>> {
  return Object.fromEntries(
    Object.entries(providers).filter(([providerId]) => isOAuthProviderId(providerId)),
  );
}

export function getOAuthProviderStrategy(providerId: string): OAuthProviderStrategy | undefined {
  if (!isOAuthProviderId(providerId)) return undefined;
  return providerStrategies[providerId];
}

function normalizeGenericIdentity(payload: Record<string, unknown>, config: OAuthProviderConfig, providerVerified?: boolean): OAuthIdentity {
  const response = asRecord(payload.response);
  const kakaoAccount = asRecord(payload.kakao_account);
  const profile = asRecord(payload.properties);
  const mappedEmail = config.emailPath ? firstString(payload, [config.emailPath]) : '';
  const mappedId = config.userIdPath ? firstString(payload, [config.userIdPath]) : '';
  const mappedName = config.namePath ? firstString(payload, [config.namePath]) : '';
  const mappedVerification = config.emailVerifiedPath ? valueAtPath(payload, config.emailVerifiedPath) : undefined;
  const email = mappedEmail || firstString(response, ['email']) || firstString(kakaoAccount, ['email']) || firstString(payload, ['email']);
  const verified = providerVerified ?? (config.emailVerifiedPath
    ? isVerifiedValue(mappedVerification)
    : isVerifiedValue(response.email_verified)
      || isVerifiedValue(response.verified_email)
      || isVerifiedValue(payload.email_verified)
      || isVerifiedValue(payload.verified_email));
  const id = mappedId || firstString(response, ['sub', 'id']) || firstString(payload, ['sub', 'id']);
  const name = mappedName || firstString(response, ['name', 'nickname'])
    || firstString(payload, ['name', 'nickname'])
    || firstString(asRecord(payload.properties), ['nickname'])
    || firstString(profile, ['nickname'])
    || email;
  if (!id || exceedsCharacterLimit(id, MAX_PROVIDER_ACCOUNT_ID_LENGTH)) {
    throw new ApplicationError({ code: 'OAUTH_IDENTITY_INCOMPLETE', status: HttpStatus.BAD_GATEWAY });
  }
  return { id, email, name, emailVerified: verified };
}

function isVerifiedValue(value: unknown): boolean {
  return value === true
    || (typeof value === 'string' && ['true', 'yes', '1', 'verified'].includes(value.trim().toLowerCase()));
}

function exceedsCharacterLimit(value: string, maxCharacters: number): boolean {
  if (value.length <= maxCharacters) return false;
  let characters = 0;
  for (const _character of value) {
    characters += 1;
    if (characters > maxCharacters) return true;
  }
  return false;
}

function valueAtPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => {
    if (!current || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[key];
  }, value);
}

function firstString(value: unknown, paths: string[]): string {
  for (const path of paths) {
    const candidate = valueAtPath(value, path);
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (typeof candidate === 'number' && Number.isSafeInteger(candidate)) return String(candidate);
  }
  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
