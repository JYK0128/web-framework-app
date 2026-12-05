import OAuth2Strategy from 'passport-oauth2';

import type { OAuthHttpRequest } from './oauth-provider.interface';
import { readOAuthResponseText } from './oauth-response';

interface OAuth2ClientInternals {
  getOAuthAccessToken: (
    code: string,
    params: Record<string, string>,
    callback: (error: unknown, accessToken?: string, refreshToken?: string, tokenParams?: Record<string, unknown>) => void,
  ) => void
  _request: (
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string | null,
    accessToken: string | null,
    callback: (error: unknown, body?: string, response?: { statusCode?: number }) => void,
  ) => void
}

export interface OAuth2TransportOptions {
  request: OAuthHttpRequest
  requestTimeoutMs: number
  preventRedirects: boolean
  tokenUrl: string
  tokenAuthMethod?: 'client_secret_post' | 'client_secret_basic'
  idTokenOnly: boolean
  clientId: string
  clientSecret: string
}

export class ConfiguredOAuth2Strategy extends OAuth2Strategy {
  constructor(
    options: OAuth2Strategy.StrategyOptions,
    verify: OAuth2Strategy.VerifyFunction,
    private readonly transport: OAuth2TransportOptions,
  ) {
    super(options, verify);
    this.configureTokenRequest();
    this.configureIdTokenOnlyResponse();
  }

  private configureIdTokenOnlyResponse(): void {
    if (!this.transport.idTokenOnly) return;

    const client = this._oauth2 as unknown as OAuth2ClientInternals;
    const getOAuthAccessToken = client.getOAuthAccessToken.bind(client);
    client.getOAuthAccessToken = (code, params, callback) => {
      getOAuthAccessToken(code, params, (error, accessToken, refreshToken, tokenParams) => {
        if (!error && !accessToken && typeof tokenParams?.id_token === 'string' && tokenParams.id_token.length > 0) {
          // Passport OAuth2 requires an access token before invoking the verify callback.
          // ID-token-only providers skip user-profile loading, so this sentinel is never sent upstream.
          callback(null, 'id-token-only', refreshToken, tokenParams);
          return;
        }
        callback(error, accessToken, refreshToken, tokenParams);
      });
    };
  }

  private configureTokenRequest(): void {
    const client = this._oauth2 as unknown as OAuth2ClientInternals;
    client._request = (method, url, headers, body, accessToken, callback) => {
      const requestHeaders = { ...headers };
      let requestBody = body;
      if (method === 'POST' && url === this.transport.tokenUrl && this.transport.tokenAuthMethod === 'client_secret_basic') {
        const tokenParams = new URLSearchParams(body ?? '');
        tokenParams.delete('client_id');
        tokenParams.delete('client_secret');
        const credentials = `${formUrlEncode(this.transport.clientId)}:${formUrlEncode(this.transport.clientSecret)}`;
        requestHeaders.Authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
        requestBody = tokenParams.toString();
      }

      void this.transport.request(url, {
        method,
        headers: accessToken ? { ...requestHeaders, Authorization: `Bearer ${accessToken}` } : requestHeaders,
        ...(method === 'POST' && requestBody ? { body: requestBody } : {}),
        signal: AbortSignal.timeout(this.transport.requestTimeoutMs),
      }, { preventRedirects: this.transport.preventRedirects })
        .then(async (response) => callback(null, await readOAuthResponseText(response), { statusCode: response.status }))
        .catch((error: unknown) => callback(error));
    };
  }
}

function formUrlEncode(value: string): string {
  return new URLSearchParams({ value }).toString().slice('value='.length);
}
