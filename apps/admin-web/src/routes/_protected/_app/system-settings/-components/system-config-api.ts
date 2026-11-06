import { useQuery } from '@tanstack/react-query';

import type { GetSystemConfigResponseDto } from '~/.generated/api/model';
import { axios } from '~/lib/axios';

const SYSTEM_CONFIG_URL = '/api/v1/system-config';
type SystemSettingsData = Pick<GetSystemConfigResponseDto, 'notification' | 'oauth' | 'webhook' | 'adminEmail'> & { faqAi: FaqAiSettings };
export type FaqAiSettings = {
  chatProvider: 'google' | 'openai' | 'anthropic'
  chatModel: string
  embeddingProvider: 'google' | 'openai'
  embeddingModel: string
  googleApiKey: string
  openaiApiKey: string
  anthropicApiKey: string
};
const DEFAULT_FAQ_AI_SETTINGS: FaqAiSettings = {
  chatProvider: 'google',
  chatModel: 'gemini-3.1-flash-lite',
  embeddingProvider: 'google',
  embeddingModel: 'gemini-embedding-001',
  googleApiKey: '',
  openaiApiKey: '',
  anthropicApiKey: '',
};

export const getSystemSettingsQueryKey = () => [SYSTEM_CONFIG_URL] as const;

export function useSystemSettingsQuery() {
  return useQuery({
    queryKey: getSystemSettingsQueryKey(),
    refetchOnReconnect: false,
    queryFn: async () => {
      const response = await axios<SystemSettingsData>({ url: SYSTEM_CONFIG_URL, method: 'GET' });
      return { ...response, faqAi: response.faqAi ?? DEFAULT_FAQ_AI_SETTINGS };
    },
  });
}
