import { HttpStatus } from '@nestjs/common';
import { ApplicationError } from '@pkg/shared/common';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function getOAuthProviderConfigurationIssues(value: unknown, allowHttp: boolean): string[] {
  if (!isRecord(value)) return ['provider'];
  const config = value;
  const values: Record<string, unknown> = {
    name: config.name,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    authorizeUrl: config.authorizeUrl,
    tokenUrl: config.tokenUrl,
    userInfoUrl: config.userInfoUrl,
    jwksUrl: config.jwksUrl,
    issuer: config.issuer,
    scope: config.scope,
    iconUrl: config.iconUrl,
    brandColor: config.brandColor,
    brandTextColor: config.brandTextColor,
    userIdPath: config.userIdPath,
    emailPath: config.emailPath,
    namePath: config.namePath,
    emailVerifiedPath: config.emailVerifiedPath,
  };
  return [...new Set([
    ...getFieldTypeIssues(config, values),
    ...getRequiredFieldIssues(config, values),
    ...getUrlIssues(config, values, allowHttp),
  ])];
}

function getFieldTypeIssues(config: Record<string, unknown>, values: Record<string, unknown>): string[] {
  const optionalStringFields = Object.keys(values);
  const issues = optionalStringFields.filter((field) => values[field] !== undefined && typeof values[field] !== 'string');
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') issues.push('enabled');
  if (config.idTokenOnly !== undefined && typeof config.idTokenOnly !== 'boolean') issues.push('idTokenOnly');
  if (config.tokenAuthMethod !== undefined && config.tokenAuthMethod !== 'client_secret_post' && config.tokenAuthMethod !== 'client_secret_basic') {
    issues.push('tokenAuthMethod');
  }
  return issues;
}

function getRequiredFieldIssues(config: Record<string, unknown>, values: Record<string, unknown>): string[] {
  if (config.enabled !== true) return [];
  const fields = [
    'clientId',
    'clientSecret',
    'authorizeUrl',
    'tokenUrl',
    ...(config.idTokenOnly === true ? ['jwksUrl', 'issuer'] : ['userInfoUrl']),
  ];
  return fields.filter((field) => !isNonEmptyString(values[field]));
}

function getUrlIssues(config: Record<string, unknown>, values: Record<string, unknown>, allowHttp: boolean): string[] {
  const urlFields = ['authorizeUrl', 'tokenUrl', ...(config.idTokenOnly === true ? ['jwksUrl', 'issuer'] : ['userInfoUrl'])];
  const allowedProtocols = allowHttp ? ['https:', 'http:'] : ['https:'];
  const issues: string[] = [];
  for (const field of urlFields) {
    const value = values[field];
    if (typeof value !== 'string' || !value.trim()) continue;
    try {
      const url = new URL(value.trim());
      if (!allowedProtocols.includes(url.protocol) || url.username || url.password || url.hash) issues.push(field);
    }
    catch {
      issues.push(field);
    }
  }
  return issues;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function assertOAuthProviderConfigurationsAreValid(value: unknown, allowHttp: boolean): void {
  if (!isRecord(value)) return;

  const invalidProviders: { providerId: string, fields: string[] }[] = [];
  for (const [providerId, provider] of Object.entries(value)) {
    const fields = getOAuthProviderConfigurationIssues(provider, allowHttp);
    if (fields.length > 0) invalidProviders.push({ providerId, fields });
  }

  if (invalidProviders.length > 0) {
    throw new ApplicationError({
      code: 'OAUTH_PROVIDER_CONFIG_INVALID',
      status: HttpStatus.BAD_REQUEST,
      details: { providers: invalidProviders },
    });
  }
}
