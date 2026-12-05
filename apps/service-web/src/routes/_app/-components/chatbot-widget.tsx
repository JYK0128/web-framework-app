import { z } from '@pkg/shared/common';
import { Button, FormLayout, FormSubmit, Modal, useAppForm } from '@pkg/web-core/ui';
import { Link } from '@tanstack/react-router';
import { Bot, MessageCircle, Send } from 'lucide-react';
import { useRef, useState } from 'react';

import { useFaqsControllerChatV1 } from '~/.generated/api/endpoints/faqs/faqs';
import type { FaqChatSource } from '~/.generated/api/model';

type ChatMessage = {
  id: number
  role: 'user' | 'assistant'
  content: string
  sources?: FaqChatSource[]
  needsHumanSupport?: boolean
};

export function ChatbotWidget({ userId }: { userId: string | null }) {
  const identityKey = userId === null ? 'anonymous' : `user:${userId}`;
  return <ChatbotConversation key={identityKey} />;
}

function ChatbotConversation() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const nextMessageId = useRef(0);
  const chat = useFaqsControllerChatV1();
  const form = useAppForm({
    defaultValues: { question: '' },
    validators: {
      onSubmit: z.object({ question: z.string().trim().min(1, '질문을 입력해 주세요.').max(1_000) }),
    },
    onSubmit: async ({ value }) => {
      const question = value.question.trim();
      const response = await chat.mutateAsync({ data: { question } });
      const id = nextMessageId.current;
      nextMessageId.current += 2;
      setMessages((current) => [
        ...current,
        { id, role: 'user', content: question },
        {
          id: id + 1,
          role: 'assistant',
          content: response.answer,
          sources: response.sources,
          needsHumanSupport: response.needsHumanSupport,
        },
      ]);
      form.reset();
    },
  });

  return (
    <>
      <Button
        type="button"
        size="icon"
        className="fixed bottom-6 right-6 z-50 size-14 rounded-full shadow-lg"
        aria-label="챗봇 열기"
        title="챗봇"
        onClick={() => setOpen(true)}
      >
        <MessageCircle className="size-6" />
      </Button>
      <Modal open={open} onOpenChange={setOpen}>
        <Modal.Content
          size="sm"
          className="
            flex max-h-[min(80dvh,42rem)] flex-col gap-0 overflow-hidden p-0
          "
        >
          <Modal.Header className="border-b px-5 py-4">
            <Modal.Title className="flex items-center gap-2">
              <Bot className="size-5" />
              챗봇
            </Modal.Title>
            <Modal.Description>등록된 FAQ를 찾아 답변해 드려요.</Modal.Description>
          </Modal.Header>
          <Modal.Body className="
            grid grid-rows-[minmax(8rem,1fr)_auto] overflow-hidden
          "
          >
            <div className="scroll-y grid content-start gap-3 p-4" aria-live="polite">
              {messages.length === 0 && (
                <p className="
                  rounded-lg bg-muted p-3 text-sm text-muted-foreground
                "
                >
                  궁금한 내용을 편하게 질문해 주세요. 답변에는 참고한 FAQ가 표시됩니다.
                </p>
              )}
              {messages.map((message) => (
                <div
                  key={message.id}
                  className={`
                    grid gap-2
                    ${message.role === 'user'
                  ? `justify-items-end`
                  : `justify-items-start`}
                  `}
                >
                  <p className={`
                    max-w-[90%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm
                    ${message.role === 'user'
                  ? `bg-primary text-primary-foreground`
                  : `bg-muted`}
                  `}
                  >
                    {message.content}
                  </p>
                  {message.role === 'assistant' && (message.sources?.length ?? 0) > 0 && (
                    <div className="grid gap-1.5 pl-1">
                      <span className="
                        text-xs font-medium text-muted-foreground
                      "
                      >
                        참고한 FAQ
                      </span>
                      {message.sources?.map((source) => (
                        <Link
                          key={source.id}
                          to="/faq"
                          search={{ search: source.question }}
                          className="
                            text-xs text-primary underline underline-offset-2
                          "
                          onClick={() => setOpen(false)}
                        >
                          {source.question}
                        </Link>
                      ))}
                    </div>
                  )}
                  {message.role === 'assistant' && message.needsHumanSupport && (
                    <Link
                      to="/qna"
                      className="
                        text-sm font-medium text-primary underline
                        underline-offset-2
                      "
                      onClick={() => setOpen(false)}
                    >
                      문의 남기기
                    </Link>
                  )}
                </div>
              ))}
              {chat.isPending && (
                <p className="text-sm text-muted-foreground" role="status">답변을 준비하고 있어요…</p>
              )}
            </div>
            <form.AppForm>
              <FormLayout
                id="chatbot-form"
                className="
                  grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 border-t
                  p-3
                "
                onSubmit={() => form.handleSubmit()}
              >
                <form.AppField name="question">
                  {(field) => <field.Input label="질문" placeholder="예: 비밀번호를 잊어버렸어요" autoComplete="off" maxLength={1_000} />}
                </form.AppField>
                <FormSubmit form="chatbot-form" size="icon" aria-label="질문 보내기" disabled={chat.isPending}>
                  <Send className="size-4" />
                </FormSubmit>
              </FormLayout>
            </form.AppForm>
          </Modal.Body>
        </Modal.Content>
      </Modal>
    </>
  );
}
