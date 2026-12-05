import { useQuery } from '@tanstack/react-query';

import type { GetSystemConfigResponseDto } from '~/.generated/api/model';
import { axios } from '~/lib/axios';

const SYSTEM_CONFIG_URL = '/api/v1/system-config';
export type FaqAiSettings = GetSystemConfigResponseDto['faqAi'];

export const getSystemSettingsQueryKey = () => [SYSTEM_CONFIG_URL] as const;

export function useSystemSettingsQuery() {
  return useQuery({
    queryKey: getSystemSettingsQueryKey(),
    refetchOnReconnect: false,
    queryFn: async () => {
      return axios<GetSystemConfigResponseDto>({ url: SYSTEM_CONFIG_URL, method: 'GET' });
    },
  });
}
