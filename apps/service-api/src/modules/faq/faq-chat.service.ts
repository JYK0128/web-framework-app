import { Injectable, ServiceUnavailableException } from '@nestjs/common';

import { FaqChatResponseDto, FaqChatSourceDto } from '~/modules/faq/faq-chat.response.dto';
import { FaqEmbeddingService, MINIMUM_FAQ_SIMILARITY } from '~/modules/faq/faq-embedding.service';

import { FaqModelClient } from './faq-model.client';

@Injectable()
export class FaqChatService {
  constructor(
    private readonly embeddings: FaqEmbeddingService,
    private readonly model: FaqModelClient,
  ) {}

  async answer(question: string): Promise<FaqChatResponseDto> {
    const settings = await this.model.loadSettings();
    if (!this.model.isChatConfigured(settings) || !this.model.isEmbeddingConfigured(settings)) {
      throw new ServiceUnavailableException('FAQ AI providers are not configured');
    }

    const matches = await this.embeddings.search(question, undefined, 5, settings);
    const sources = matches.filter((faq) => faq.similarity >= MINIMUM_FAQ_SIMILARITY);
    if (sources.length === 0) {
      return FaqChatResponseDto.parse({
        answer: '등록된 FAQ에서 관련된 답변을 찾지 못했어요. FAQ를 확인하거나 문의를 남겨 주세요.',
        sources: [],
        needsHumanSupport: true,
      });
    }

    const result = await this.model.answer(question, sources, settings);
    const usedSourceIds = new Set(result.sourceIds);
    return FaqChatResponseDto.parse({
      answer: result.answer,
      sources: FaqChatSourceDto.parseArray(sources.filter(({ id }) => usedSourceIds.has(id)).map(({ id, category, question: faqQuestion }) => ({ id, category, question: faqQuestion }))),
      needsHumanSupport: result.needsHumanSupport,
    });
  }
}
