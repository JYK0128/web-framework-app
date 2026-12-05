import { confirm, FormLayout, runAsyncAction, SectionCard, useAppForm } from '@pkg/web-core/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, RefreshCw, Send } from 'lucide-react';
import { forwardRef, useImperativeHandle, useState } from 'react';

import { systemConfigControllerTestWebhookV1 } from '~/.generated/api/endpoints/system-configs/system-configs';
import { getWebhooksControllerGetFailedDeliveriesV1QueryKey, useWebhooksControllerGetFailedDeliveriesV1, useWebhooksControllerRetryFailedDeliveryV1 } from '~/.generated/api/endpoints/webhooks/webhooks';
import type { AdminWebhookConfigResponseDto, AdminWebhookConfigResponseDtoType, TestWebhookRequestDto, UpdateWebhookConfigDto } from '~/.generated/api/model';
import { Button, Switch } from '~/.generated/shadcn/components/ui';

export interface WebhookTabHandle {
  submitData: () => Promise<UpdateWebhookConfigDto | null | undefined>
}

export interface WebhookTabProps {
  webhook: AdminWebhookConfigResponseDto
}

const WEBHOOK_PLACEHOLDERS: Record<AdminWebhookConfigResponseDtoType, string> = {
  SLACK: 'https://hooks.slack.com/services/T00.../B00.../...',
  DISCORD: 'https://discord.com/api/webhooks/...',
  CHANNEL_TALK: 'https://api.channel.io/open/v5/groups/.../messages',
  TEAMS: 'https://outlook.office.com/webhook/...',
};

export const WebhookTab = forwardRef<WebhookTabHandle, WebhookTabProps>(function WebhookTab(
  { webhook }: WebhookTabProps,
  ref,
) {
  const webhookForm = useAppForm({
    defaultValues: {
      enabled: webhook.enabled,
      type: webhook.type,
      cooldownMinutes: webhook.cooldownMinutes,
      webhookUrl: '',
    },
  });

  useImperativeHandle(ref, () => ({
    submitData: async () => {
      if (!webhookForm.state.isDirty) return undefined;
      const isValid = await webhookForm.validateAllFields('submit');
      if (!isValid) return null;
      const { webhookUrl, ...config } = webhookForm.state.values;
      const url = webhookUrl.trim();
      return { ...config, ...(url ? { webhookUrl: url } : {}) };
    },
  }));

  const testWebhookMutation = useMutation({
    mutationFn: (data: TestWebhookRequestDto) => systemConfigControllerTestWebhookV1(data),
  });

  const handleTestWebhook = () => {
    const { type, webhookUrl } = webhookForm.state.values;
    const url = (webhookUrl ?? '').trim();
    if (!url) return;
    testWebhookMutation.mutate({ type, webhookUrl: url });
  };

  return (
    <webhookForm.AppForm>
      <FormLayout
        id="webhook-form"
        onSubmit={() => webhookForm.handleSubmit()}
        className="flex flex-col gap-6"
      >
        <SectionCard
          variant="ghost"
          textSize="base"
          icon="bell"
          title="문의 알림"
          description="새 문의와 미응답 문의에 대해 운영자가 받을 알림 채널을 설정합니다."
        >
          <SectionCard.Actions>
            <webhookForm.AppField name="enabled">
              {(field) => (
                <Switch
                  checked={field.state.value}
                  onCheckedChange={(checked) => field.handleChange(checked)}
                  aria-label="문의 웹훅 활성화"
                />
              )}
            </webhookForm.AppField>
          </SectionCard.Actions>
          <SectionCard.Content>
            <webhookForm.AppField name="enabled">
              {(enabledField) => {
                const isEnabled = enabledField.state.value;
                return (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap gap-4">
                      <div className="min-w-[200px] flex-1">
                        <webhookForm.AppField name="type">
                          {(field) => (
                            <field.Select
                              label="웹훅 채널 종류"
                              placeholder="웹훅 채널을 선택해 주세요"
                              disabled={!isEnabled}
                              showError={false}
                              options={[
                                { label: 'Slack', value: 'SLACK' },
                                { label: 'Discord', value: 'DISCORD' },
                                { label: 'Channel Talk', value: 'CHANNEL_TALK' },
                                { label: 'Microsoft Teams', value: 'TEAMS' },
                              ]}
                            />
                          )}
                        </webhookForm.AppField>
                      </div>
                      <div className="min-w-[200px] flex-1">
                        <webhookForm.AppField name="cooldownMinutes">
                          {(field) => (
                            <field.Input
                              label="재알림 간격"
                              placeholder="재알림 간격을 입력해 주세요."
                              type="number"
                              min={1}
                              max={1440}
                              rightSide="분"
                              disabled={!isEnabled}
                              showError={false}
                            />
                          )}
                        </webhookForm.AppField>
                      </div>
                    </div>
                    <div className="
                      flex flex-col gap-3
                      sm:flex-row sm:items-end
                    "
                    >
                      <webhookForm.AppField name="type">
                        {(typeField) => {
                          const placeholder = WEBHOOK_PLACEHOLDERS[typeField.state.value] ?? WEBHOOK_PLACEHOLDERS.SLACK;
                          return (
                            <webhookForm.AppField name="webhookUrl">
                              {(urlField) => (
                                <urlField.Input
                                  label="웹훅 수신 URL"
                                  placeholder={placeholder}
                                  disabled={!isEnabled}
                                  showError={false}
                                />
                              )}
                            </webhookForm.AppField>
                          );
                        }}
                      </webhookForm.AppField>
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        className="shrink-0"
                        disabled={!isEnabled || testWebhookMutation.isPending}
                        onClick={handleTestWebhook}
                      >
                        <Send className="mr-1.5 size-4" />
                        {testWebhookMutation.isPending ? '발송 중...' : '테스트 발송'}
                      </Button>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      URL은 보안상 다시 표시하지 않습니다. 비워두면 저장된 URL을 유지하며, 새 URL을 입력하면 교체합니다. 테스트 발송은 입력한 URL로 전송합니다.
                    </p>
                  </div>
                );
              }}
            </webhookForm.AppField>
          </SectionCard.Content>
        </SectionCard>
        <FailedWebhookDeliveries />
      </FormLayout>
    </webhookForm.AppForm>
  );
});

function FailedWebhookDeliveries() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const params = { page, limit: 20 };
  const query = useWebhooksControllerGetFailedDeliveriesV1(params);
  const retry = useWebhooksControllerRetryFailedDeliveryV1({
    mutation: {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: getWebhooksControllerGetFailedDeliveriesV1QueryKey() }),
    },
  });

  const retryDelivery = async (id: string) => {
    if (!await confirm({ title: '웹훅 전송 재시도', description: '실패한 알림 전송을 다시 시도하시겠습니까?' })) return;
    await retry.mutateAsync({ deliveryId: id });
  };

  const deliveries = query.data?.items ?? [];

  return (
    <SectionCard
      variant="ghost"
      textSize="base"
      icon="bell"
      title="실패한 알림 전송"
      description="최근 실패한 전송을 확인하고 다시 시도합니다."
    >
      <SectionCard.Content>
        {query.isPending && <p className="text-sm text-muted-foreground">실패한 전송을 불러오는 중입니다.</p>}
        {query.isError && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-destructive">실패한 전송을 불러오지 못했습니다.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>다시 불러오기</Button>
          </div>
        )}
        {!query.isPending && !query.isError && query.data?.totalCount === 0 && (
          <p className="text-sm text-muted-foreground">현재 실패한 전송이 없습니다.</p>
        )}
        {(query.data?.totalCount ?? 0) > 0 && (
          <div className="grid gap-3">
            <ul className="divide-y rounded-md border">
              {deliveries.map((delivery) => (
                <li
                  key={delivery.id}
                  className="
                    flex flex-wrap items-center justify-between gap-3 p-3
                  "
                >
                  <div className="grid gap-1 text-sm">
                    <span>
                      {new Date(delivery.failedAt).toLocaleString('ko-KR')}
                      {' '}
                      ·
                      {' '}
                      {delivery.attempts}
                      회 시도
                    </span>
                    <span className="text-muted-foreground">
                      {delivery.lastErrorType ?? '전송 실패'}
                      {' '}
                      · 미전송:
                      {[delivery.webhookPending && '웹훅', delivery.alertPending && '실시간 알림'].filter(Boolean).join(', ') || '없음'}
                    </span>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={retry.isPending} onClick={() => runAsyncAction(() => retryDelivery(delivery.id))}>
                    <RefreshCw className="mr-1.5 size-4" />
                    재시도
                  </Button>
                </li>
              ))}
              {deliveries.length === 0 && (
                <li className="p-3 text-sm text-muted-foreground">이 페이지에 표시할 실패 전송이 없습니다.</li>
              )}
            </ul>
            {query.data && (
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                  총
                  {' '}
                  {query.data.totalCount}
                  건 ·
                  {' '}
                  {query.data.page}
                  /
                  {query.data.totalPages}
                  페이지
                </p>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={!query.data.hasPrevPage || query.isFetching} onClick={() => setPage((current) => current - 1)}>
                    <ChevronLeft className="size-4" />
                    이전
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={!query.data.hasNextPage || query.isFetching} onClick={() => setPage((current) => current + 1)}>
                    다음
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </SectionCard.Content>
    </SectionCard>
  );
}
