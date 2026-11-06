import { z } from '@pkg/shared/common';
import { FormLayout, SectionCard, useAppForm } from '@pkg/web-core/ui';
import { forwardRef, useImperativeHandle } from 'react';

import type { FaqAiSettings } from './system-config-api';

type FaqAiSettingsPayload = FaqAiSettings;

export type ChatbotSettingsTabHandle = {
  submitData: () => Promise<FaqAiSettingsPayload | null | undefined>
};

export const ChatbotSettingsTab = forwardRef<ChatbotSettingsTabHandle, { settings: FaqAiSettings }>(function ChatbotSettingsTab({ settings }, ref) {
  const form = useAppForm({
    defaultValues: {
      chatProvider: settings.chatProvider,
      chatModel: settings.chatModel,
      embeddingProvider: settings.embeddingProvider,
      embeddingModel: settings.embeddingModel,
      googleApiKey: '',
      openaiApiKey: '',
      anthropicApiKey: '',
    },
    validators: {
      onSubmit: z.object({
        chatProvider: z.enum(['google', 'openai', 'anthropic']),
        chatModel: z.string().trim().min(1, '답변 모델을 입력해 주세요.').max(128),
        embeddingProvider: z.enum(['google', 'openai']),
        embeddingModel: z.string().trim().min(1, '임베딩 모델을 입력해 주세요.').max(128),
        googleApiKey: z.string().max(500),
        openaiApiKey: z.string().max(500),
        anthropicApiKey: z.string().max(500),
      }),
    },
  });

  useImperativeHandle(ref, () => ({
    submitData: async () => {
      if (!form.state.isDirty) return undefined;
      const isValid = await form.validateAllFields('submit');
      if (!isValid) return null;
      return form.state.values;
    },
  }));

  return (
    <form.AppForm>
      <FormLayout
        id="faq-ai-settings-form"
        onSubmit={() => void form.handleSubmit()}
        className="flex flex-col gap-6"
      >
        <SectionCard
          variant="ghost"
          textSize="base"
          icon="bot"
          title="챗봇"
          description="제공자, 모델, API 키를 설정합니다. API 키는 암호화해 저장하며 다시 표시하지 않습니다."
        >
          <SectionCard.Content>
            <div className="
              grid gap-5
              md:grid-cols-2
            "
            >
              <form.AppField name="chatProvider">
                {(field) => (
                  <field.Select
                    label="답변 제공자"
                    options={[
                      { label: 'Google AI Studio', value: 'google' },
                      { label: 'OpenAI', value: 'openai' },
                      { label: 'Anthropic Claude', value: 'anthropic' },
                    ]}
                  />
                )}
              </form.AppField>
              <form.AppField name="chatModel">
                {(field) => <field.Input label="답변 모델" placeholder="gemini-3.1-flash-lite" required />}
              </form.AppField>
              <form.AppField name="embeddingProvider">
                {(field) => (
                  <field.Select
                    label="임베딩 제공자"
                    options={[
                      { label: 'Google AI Studio', value: 'google' },
                      { label: 'OpenAI', value: 'openai' },
                    ]}
                  />
                )}
              </form.AppField>
              <form.AppField name="embeddingModel">
                {(field) => <field.Input label="임베딩 모델" placeholder="gemini-embedding-001" required />}
              </form.AppField>
              <form.AppField name="googleApiKey">
                {(field) => (
                  <field.Input
                    type="password"
                    autoComplete="new-password"
                    label="Google API 키"
                    placeholder="변경할 때만 입력하세요. 비워두면 기존 키를 유지합니다."
                  />
                )}
              </form.AppField>
              <form.AppField name="openaiApiKey">
                {(field) => (
                  <field.Input
                    type="password"
                    autoComplete="new-password"
                    label="OpenAI API 키"
                    placeholder="변경할 때만 입력하세요. 비워두면 기존 키를 유지합니다."
                  />
                )}
              </form.AppField>
              <form.AppField name="anthropicApiKey">
                {(field) => (
                  <field.Input
                    type="password"
                    autoComplete="new-password"
                    label="Anthropic API 키"
                    placeholder="변경할 때만 입력하세요. 비워두면 기존 키를 유지합니다."
                  />
                )}
              </form.AppField>
            </div>
          </SectionCard.Content>
        </SectionCard>
      </FormLayout>
    </form.AppForm>
  );
});
