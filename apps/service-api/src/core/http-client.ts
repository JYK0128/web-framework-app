import { createExternalHttpClient } from '@pkg/server-core/http/external-http-client';
import { TimeUtil } from '@pkg/shared/common';

import { SECURITY_CONFIG } from '~/app.config';

/** Shared Axios instance for outbound HTTP integrations. */
export const httpClient = createExternalHttpClient({ timeout: TimeUtil.ms.second(SECURITY_CONFIG.integrations.oauthProviderRequestTimeoutSeconds) });
