import { lookupPublicHost, type OAuthHttpRequest } from '@pkg/server-core/oauth';

import { httpClient } from '~/core/http-client';

export const oauthClient: { request: OAuthHttpRequest } = {
  request: async (url, init, options) => {
    const response = await httpClient.request<unknown>({
      url: String(url),
      method: init.method,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      data: init.body,
      responseType: 'text',
      maxContentLength: 1024 * 1024,
      maxBodyLength: 1024 * 1024,
      signal: init.signal ?? undefined,
      lookup: lookupPublicHost,
      proxy: false,
      ...(options?.preventRedirects ? { maxRedirects: 0 } : {}),
    });
    let body: string | null = null;
    if (![204, 205, 304].includes(response.status)) {
      body = typeof response.data === 'string' ? response.data : JSON.stringify(response.data) ?? '';
    }
    return new Response(body, { status: response.status, headers: { 'Content-Type': 'application/json' } });
  },
};
