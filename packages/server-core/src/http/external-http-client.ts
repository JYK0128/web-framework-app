import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';

export const EXTERNAL_HTTP_MAX_RESPONSE_BYTES = 1024 * 1024;
export const EXTERNAL_HTTP_MAX_REQUEST_BYTES = 1024 * 1024;

type ExternalHttpClientConfig = Omit<AxiosRequestConfig, 'maxRedirects' | 'validateStatus'>;

export function createExternalHttpClient(config: ExternalHttpClientConfig = {}): AxiosInstance {
  return axios.create({
    ...config,
    maxRedirects: 0,
    maxContentLength: config.maxContentLength ?? EXTERNAL_HTTP_MAX_RESPONSE_BYTES,
    maxBodyLength: config.maxBodyLength ?? EXTERNAL_HTTP_MAX_REQUEST_BYTES,
    validateStatus: () => true,
  });
}
