import { createAxiosClient } from '@pkg/web-core/runtime/browser';
import { createIsomorphicFn } from '@tanstack/react-start';
import type { AxiosRequestConfig } from 'axios';

import { SILENT_QUERY_PATHS } from '~/app.config';
import { getI18n } from '~/i18n/i18n';
import { serverEnvSchema } from '~/lib/server-env';

const getServerOrigin = createIsomorphicFn()
  .server(() => serverEnvSchema.shape.APP_BASE_URL.parse(process.env.APP_BASE_URL))
  .client(() => undefined);

const client = createAxiosClient({
  getI18n,
  silentQueryPaths: SILENT_QUERY_PATHS,
  getServerOrigin,
});

export const axios = <T>(config: AxiosRequestConfig, options?: AxiosRequestConfig) => client<T>(config, options);

export default axios;
