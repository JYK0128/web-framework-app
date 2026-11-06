export interface OAuthProviderMeta {
  id: SupportedOAuthProviderId
  name: string
  defaultScope?: string
  iconUrl?: string
  iconFiles?: File[]
  brandColor?: string
  brandTextColor?: string
  authorizeUrl?: string
  tokenUrl?: string
  userInfoUrl?: string
  userIdPath?: string
  emailPath?: string
  namePath?: string
  emailVerifiedPath?: string
  tokenAuthMethod?: 'client_secret_post' | 'client_secret_basic'
  idTokenOnly?: boolean
  jwksUrl?: string
  issuer?: string
}

export const OAUTH_PROVIDER_DEFINITIONS = [
  {
    id: 'google',
    name: 'Google',
  },
  {
    id: 'kakao',
    name: 'Kakao',
  },
  {
    id: 'naver',
    name: 'Naver',
  },
  { id: 'github', name: 'GitHub' },
  { id: 'apple', name: 'Apple' },
  { id: 'microsoft', name: 'Microsoft' },
  { id: 'discord', name: 'Discord' },
  { id: 'line', name: 'LINE' },
  { id: 'facebook', name: 'Facebook' },
  { id: 'instagram', name: 'Instagram' },
  { id: 'x', name: 'X (Twitter)' },
] as const;

export type SupportedOAuthProviderId = (typeof OAUTH_PROVIDER_DEFINITIONS)[number]['id'];

export function isSupportedOAuthProviderId(providerId: string): providerId is SupportedOAuthProviderId {
  return OAUTH_PROVIDER_DEFINITIONS.some(({ id }) => id === providerId);
}

export function hasOAuthProviderConnectionFields(config: {
  clientId?: string
  authorizeUrl?: string
  tokenUrl?: string
  userInfoUrl?: string
  idTokenOnly?: boolean
  jwksUrl?: string
  issuer?: string
}): boolean {
  return Boolean(
    config.clientId?.trim()
    && config.authorizeUrl?.trim()
    && config.tokenUrl?.trim()
    && (config.idTokenOnly
      ? config.jwksUrl?.trim() && config.issuer?.trim()
      : config.userInfoUrl?.trim()),
  );
}
