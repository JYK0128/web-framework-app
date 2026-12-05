import { ApplicationError } from '@pkg/shared/common';
import { FormLayout, OAuthProviderIcon, SectionCard, useAppForm } from '@pkg/web-core/ui';
import { useMutation } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { systemConfigControllerCreateOAuthIconPresignedUrlV1 } from '~/.generated/api/endpoints/system-configs/system-configs';
import type { OAuthConfigDto, OAuthProviderDetailDto } from '~/.generated/api/model';
import { Badge, Input } from '~/.generated/shadcn/components/ui';
import { getI18n } from '~/i18n/i18n';

import { hasOAuthProviderConnectionFields, isSupportedOAuthProviderId, OAUTH_PROVIDER_DEFINITIONS, type OAuthProviderMeta, type SupportedOAuthProviderId } from './oauth-provider.types';
import { OAuthProviderDetail } from './oauth-provider-detail';

type OAuthProviderConfig = OAuthProviderDetailDto & Pick<OAuthProviderMeta, 'userIdPath' | 'emailPath' | 'namePath' | 'emailVerifiedPath' | 'tokenAuthMethod' | 'idTokenOnly' | 'jwksUrl' | 'issuer'> & { iconUrl?: string };

type OAuthFormProvider = OAuthProviderConfig & {
  iconFiles: File[]
};

const defaultFieldMappings: Record<string, Pick<OAuthFormProvider, 'userIdPath' | 'emailPath' | 'namePath' | 'emailVerifiedPath'>> = {
  google: { userIdPath: 'sub', emailPath: 'email', namePath: 'name', emailVerifiedPath: 'email_verified' },
  kakao: { userIdPath: 'id', emailPath: 'kakao_account.email', namePath: 'properties.nickname', emailVerifiedPath: 'kakao_account.is_email_verified' },
  naver: { userIdPath: 'response.id', emailPath: 'response.email', namePath: 'response.name', emailVerifiedPath: '' },
};
const emptyFieldMapping = { userIdPath: '', emailPath: '', namePath: '', emailVerifiedPath: '' };
const SUPPORTED_PROVIDER_IDS = OAUTH_PROVIDER_DEFINITIONS.map(({ id }) => id);

export type OAuthMap = Partial<Record<SupportedOAuthProviderId, OAuthProviderConfig>>;

function useOAuthForm(defaultValues: Record<string, OAuthFormProvider>) {
  return useAppForm({ defaultValues });
}

export type OAuthFormInstance = ReturnType<typeof useOAuthForm>;

export interface OAuthTabHandle {
  submitData: () => Promise<OAuthConfigDto | null | undefined>
  commitPendingUploads: () => void
}

export interface OAuthTabProps {
  oauth?: OAuthConfigDto | OAuthMap
}

export const OAuthTab = forwardRef<OAuthTabHandle, OAuthTabProps>(function OAuthTab(
  { oauth }: OAuthTabProps,
  ref,
) {
  const oauthMap = useMemo<OAuthMap>(() => {
    const entries = Object.entries((oauth ?? {}) as Record<string, unknown>)
      .filter(([key, value]) => isSupportedOAuthProviderId(key) && value !== null && typeof value === 'object')
      .map(([key, value]) => [key as SupportedOAuthProviderId, value as OAuthProviderConfig] as const);
    return Object.fromEntries(entries);
  }, [oauth]);

  const [selectedProviderId, setSelectedProviderId] = useState<SupportedOAuthProviderId>(SUPPORTED_PROVIDER_IDS[0]);
  const [siteOrigin, setSiteOrigin] = useState('');
  const pendingIconUrlsRef = useRef<Record<string, string>>({});

  // 2. 검색 상태
  const [searchQuery, setSearchQuery] = useState('');

  // 3. 폼 기본값 구성
  const defaultValues = useMemo(() => {
    const values: Record<string, OAuthFormProvider> = {};

    for (const provider of OAUTH_PROVIDER_DEFINITIONS) {
      const key = provider.id;
      const val = oauthMap[key];
      const defaultMapping = defaultFieldMappings[key] ?? emptyFieldMapping;
      values[key] = {
        enabled: val?.enabled ?? false,
        name: val?.name ?? provider.name,
        clientId: val?.clientId ?? '',
        clientSecret: '',
        authorizeUrl: val?.authorizeUrl ?? '',
        tokenUrl: val?.tokenUrl ?? '',
        userInfoUrl: val?.userInfoUrl ?? '',
        tokenAuthMethod: val?.tokenAuthMethod ?? 'client_secret_post',
        idTokenOnly: val?.idTokenOnly ?? false,
        jwksUrl: val?.jwksUrl ?? '',
        issuer: val?.issuer ?? '',
        userIdPath: val?.userIdPath ?? defaultMapping.userIdPath,
        emailPath: val?.emailPath ?? defaultMapping.emailPath,
        namePath: val?.namePath ?? defaultMapping.namePath,
        emailVerifiedPath: val?.emailVerifiedPath ?? defaultMapping.emailVerifiedPath,
        scope: val?.scope ?? '',
        iconUrl: val?.iconUrl,
        brandColor: val?.brandColor ?? '#ffffff',
        brandTextColor: val?.brandTextColor ?? '#000000',
        iconFiles: [],
      };
    }

    return values;
  }, [oauthMap]);

  const oauthForm = useOAuthForm(defaultValues);
  const uploadIcon = useMutation({
    mutationFn: async (iconFile: File) => {
      const presigned = await systemConfigControllerCreateOAuthIconPresignedUrlV1({
        filename: iconFile.name,
        contentType: (iconFile.type || 'image/png') as 'image/png' | 'image/jpeg' | 'image/webp',
        fileSize: iconFile.size,
      });
      try {
        const form = new FormData();
        for (const [name, value] of Object.entries(presigned.fields)) form.append(name, value);
        form.append('file', iconFile);
        const response = await fetch(presigned.uploadUrl, {
          method: presigned.method,
          credentials: 'omit',
          ...(presigned.method === 'POST' ? { body: form } : { headers: { 'Content-Type': iconFile.type || 'image/png' }, body: iconFile }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      }
      catch (error) {
        if (error instanceof ApplicationError) toast.error(error.translate(getI18n()));
        else if (error instanceof Error) toast.error(error.message);
        throw error;
      }
      return presigned.fileUrl;
    },
  });

  useImperativeHandle(ref, () => ({
    submitData: async () => {
      if (!oauthForm.state.isDirty) return undefined;
      const isValid = await oauthForm.validateAllFields('submit');
      if (!isValid) {
        return null;
      }
      const allValues = oauthForm.state.values;
      const filtered: Record<string, OAuthProviderConfig> = {};
      try {
        for (const key of SUPPORTED_PROVIDER_IDS) {
          const values = allValues[key];
          if (!values) continue;

          let iconUrl = values.iconUrl;
          const iconFile = values.iconFiles[0];
          if (iconFile) {
            iconUrl = await uploadIcon.mutateAsync(iconFile);
            pendingIconUrlsRef.current[key] = iconUrl;
          }

          const { iconFiles: _iconFiles, ...provider } = { ...values, iconUrl };
          filtered[key] = provider;
        }
      }
      catch {
        // 업로드 오류는 전역 MutationCache에서 표시합니다.
        return null;
      }
      return filtered;
    },
    commitPendingUploads: () => {
      for (const [key, iconUrl] of Object.entries(pendingIconUrlsRef.current)) {
        oauthForm.setFieldValue(`${key}.iconUrl`, iconUrl);
        oauthForm.setFieldValue(`${key}.iconFiles`, []);
      }
      pendingIconUrlsRef.current = {};
    },
  }));

  // 프로바이더 메타 정보 조회 (oauthMap 기반으로 안전하게 캐싱)
  const resolveMeta = useCallback((key: SupportedOAuthProviderId): OAuthProviderMeta => {
    const existing = oauthMap[key];
    const definition = OAUTH_PROVIDER_DEFINITIONS.find((provider) => provider.id === key)!;
    return { ...definition, id: key, name: existing?.name || definition.name, iconUrl: existing?.iconUrl, brandColor: existing?.brandColor, brandTextColor: existing?.brandTextColor, defaultScope: existing?.scope };
  }, [oauthMap]);

  // 필터링 및 검색 적용된 메타 목록
  const filteredMetas = useMemo(() => {
    return OAUTH_PROVIDER_DEFINITIONS
      .map(({ id }) => resolveMeta(id))
      .filter((meta) => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        const matchId = meta.id.toLowerCase().includes(q);
        const matchName = meta.name.toLowerCase().includes(q);
        const localizedName = meta.name.toLowerCase();
        return matchId || matchName || localizedName.includes(q);
      });
  }, [searchQuery, resolveMeta]);

  // 현재 선택된 프로바이더 메타
  const selectedMeta = useMemo(() => {
    const found = filteredMetas.find((m) => m.id === selectedProviderId);
    if (found) return found;

    return filteredMetas[0] ?? resolveMeta(SUPPORTED_PROVIDER_IDS[0] ?? 'google');
  }, [filteredMetas, selectedProviderId, resolveMeta]);

  return (
    <oauthForm.AppForm>
      <FormLayout
        id="oauth-form"
        onSubmit={() => oauthForm.handleSubmit()}
        className="
          w-full
          lg:h-full lg:overflow-hidden
        "
      >
        <div className="
          grid grid-cols-1
          lg:grid-cols-[20rem_minmax(0,1fr)]
          gap-6
          lg:overflow-hidden lg:h-full
          pb-6
          lg:pb-0
        "
        >
          {/* 좌측 패널: 프로바이더 목록 (SectionCard) */}
          <div className="lg:h-full lg:overflow-hidden">
            <SectionCard
              className="lg:h-full lg:overflow-hidden"
              textSize="sm"
              title="소셜 로그인 (OAuth) 설정"
              description={`지원 제공사 ${OAUTH_PROVIDER_DEFINITIONS.length}개`}
            >
              <SectionCard.Content className="
                grid grid-rows-[auto_minmax(0,1fr)] overflow-hidden p-0
              "
              >
                {/* 검색창 */}
                <div className="border-b p-2">
                  <div className="relative">
                    <Search className="
                      pointer-events-none absolute left-2.5 top-1/2 size-4
                      -translate-y-1/2 text-muted-foreground
                    "
                    />
                    <Input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="OAuth / 소셜 로그인 서비스 검색..."
                      className="h-8.5 pl-8 text-xs"
                    />
                  </div>
                </div>

                {/* 공급자 스크롤 목록 */}
                <div className="
                  lg:scroll-y
                  p-2
                "
                >
                  <div className="flex flex-col gap-1.5">
                    {filteredMetas.map((meta) => {
                      const isSelected = meta.id === selectedMeta?.id;
                      const translatedName = meta.name;

                      return (
                        <oauthForm.Subscribe
                          key={meta.id}
                          selector={(state) => ({
                            enabled: state.values[meta.id]?.enabled,
                            clientId: state.values[meta.id]?.clientId ?? '',
                            authorizeUrl: state.values[meta.id]?.authorizeUrl ?? '',
                            tokenUrl: state.values[meta.id]?.tokenUrl ?? '',
                            userInfoUrl: state.values[meta.id]?.userInfoUrl ?? '',
                            idTokenOnly: state.values[meta.id]?.idTokenOnly ?? false,
                            jwksUrl: state.values[meta.id]?.jwksUrl ?? '',
                            issuer: state.values[meta.id]?.issuer ?? '',
                            name: state.values[meta.id]?.name ?? '',
                            iconUrl: state.values[meta.id]?.iconUrl || '',
                          })}
                        >
                          {({ enabled: isEnabled, clientId, authorizeUrl, tokenUrl, userInfoUrl, idTokenOnly, jwksUrl, issuer, name: formName, iconUrl }) => {
                            const isConfigured = hasOAuthProviderConnectionFields({ clientId, authorizeUrl, tokenUrl, userInfoUrl, idTokenOnly, jwksUrl, issuer });
                            const displayName = formName || translatedName;
                            return (
                              <div
                                onClick={() => setSelectedProviderId(meta.id)}
                                className={`
                                  group flex w-full items-center justify-between
                                  rounded-lg border p-2.5 text-left text-xs
                                  transition-all cursor-pointer
                                  ${
                              isSelected
                                ? `
                                  border-primary bg-primary/10 font-semibold
                                  text-foreground shadow-2xs ring-1
                                  ring-primary/30
                                `
                                : `
                                  border-border/60 bg-card text-muted-foreground
                                  hover:border-border hover:bg-accent/50
                                  hover:text-foreground
                                `
                              }
                                `}
                              >
                                {/* 좌측: 로고/아이콘 + 이름/키 */}
                                <div className="
                                  flex flex-1 items-center gap-2.5
                                "
                                >
                                  <div className="
                                    size-7 rounded-md bg-muted/80 flex
                                    items-center justify-center shrink-0 border
                                    border-border/40 overflow-hidden
                                  "
                                  >
                                    <OAuthProviderIcon
                                      iconUrl={typeof iconUrl === 'string' && iconUrl ? iconUrl : meta.iconUrl}
                                      className="size-4 shrink-0"
                                    />
                                  </div>

                                  <div className="grid gap-0.5 truncate">
                                    <div className="flex items-center gap-1.5">
                                      <span className="
                                        truncate font-semibold text-foreground
                                      "
                                      >
                                        {displayName}
                                      </span>
                                    </div>
                                    <span className="
                                      font-mono text-[10px]
                                      text-muted-foreground truncate
                                    "
                                    >
                                      {meta.id}
                                      {isEnabled && (
                                        <span className="
                                          ml-1.5 text-emerald-600
                                          dark:text-emerald-400
                                          font-sans
                                        "
                                        >
                                          ·
                                          {' '}
                                          {isConfigured ? '연동 정보 입력됨' : '설정 필요'}
                                        </span>
                                      )}
                                    </span>
                                  </div>
                                </div>

                                {/* 우측: 활성 상태 뱃지 및 액션 */}
                                <div className="
                                  flex items-center gap-1.5 shrink-0
                                "
                                >
                                  <Badge
                                    variant={isEnabled ? 'default' : 'secondary'}
                                    className={`
                                      text-[10px] px-1.5 py-0 h-4 font-normal
                                      ${
                              isEnabled
                                ? `
                                  bg-emerald-500/15 text-emerald-700
                                  dark:text-emerald-400
                                  border border-emerald-500/30
                                `
                                : ''
                              }
                                    `}
                                  >
                                    {isEnabled
                                      ? '활성화'
                                      : '비활성화'}
                                  </Badge>

                                </div>
                              </div>
                            );
                          }}
                        </oauthForm.Subscribe>
                      );
                    })}

                    {filteredMetas.length === 0 && (
                      <div className="
                        text-center py-8 text-muted-foreground text-xs
                      "
                      >
                        일치하는 OAuth 서비스가 없습니다.
                      </div>
                    )}
                  </div>
                </div>
              </SectionCard.Content>
            </SectionCard>
          </div>

          {/* 우측 패널: 선택된 공급자 상세 설정 패널 */}
          {selectedMeta
            ? (
              <OAuthProviderDetail
                key={selectedMeta.id}
                meta={selectedMeta}
                form={oauthForm}
                siteOrigin={siteOrigin}
                onSiteOriginChange={setSiteOrigin}
              />
            )
            : (
              <div className="
                flex flex-col items-center justify-center p-12 text-center
                rounded-xl border border-dashed bg-muted/20 min-h-[240px]
                lg:h-full lg:overflow-hidden
              "
              >
                <div className="
                  size-12 rounded-full bg-muted/60 flex items-center
                  justify-center mb-3
                "
                >
                  <Search className="size-6 text-muted-foreground" />
                </div>
                <h3 className="text-base font-medium">
                  일치하는 OAuth 서비스가 없습니다.
                </h3>
                <p className="text-sm text-muted-foreground mt-1 max-w-sm">
                  검색어를 변경해 지원 제공사를 찾아보세요.
                </p>
              </div>
            )}
        </div>
      </FormLayout>
    </oauthForm.AppForm>
  );
});
