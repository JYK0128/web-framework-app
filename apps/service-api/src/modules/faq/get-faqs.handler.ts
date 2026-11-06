import { Injectable } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { LoggerService } from '@pkg/server-core/logger';

import { Faq } from '~/core/database/entities/faqs';
import { FaqEmbeddingService } from '~/modules/faq/faq-embedding.service';
import { FaqItemDto } from '~/modules/faq/faq-item.dto';
import { GetFaqsQuery } from '~/modules/faq/get-faqs.query';
import { GetPublicFaqsResponseDto } from '~/modules/faq/get-public-faqs.response.dto';

@Injectable()
@QueryHandler(GetFaqsQuery)
export class GetFaqsHandler implements IQueryHandler<GetFaqsQuery, GetPublicFaqsResponseDto> {
  constructor(
    private readonly em: AppEntityManager,
    private readonly embeddings: FaqEmbeddingService,
    private readonly logger: LoggerService,
  ) {}

  async execute(query: GetFaqsQuery): Promise<GetPublicFaqsResponseDto> {
    const { input } = query;
    const { where, ...options } = input.toQuery();

    if (input.search?.trim()) {
      try {
        const matches = await this.embeddings.search(input.search.trim(), input.category, input.limit);
        if (matches.length > 0) {
          const categories = await this.em.find(Faq, { isPublished: true }, { fields: ['category'], orderBy: { category: 'ASC' } });
          return GetPublicFaqsResponseDto.parse({
            items: matches.map((faq) => FaqItemDto.parse(faq)),
            categories: [...new Set(categories.map((faq) => faq.category))],
            startCursor: null,
            endCursor: null,
            hasNextPage: false,
            hasPrevPage: false,
            totalCount: matches.length,
          });
        }
      }
      catch (error) {
        this.logger.warn('FAQ semantic search failed; using text search', {
          event: 'faq.semantic_search_fallback',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }, 'FAQ');
      }
    }

    const result = await this.em.findByCursor(Faq, {
      ...options,
      where: { $and: [{ isPublished: true }, where] },
    });
    const categories = await this.em.find(Faq, { isPublished: true }, { fields: ['category'], orderBy: { category: 'ASC' } });
    return GetPublicFaqsResponseDto.parse({
      ...result,
      items: result.items.map((faq) => FaqItemDto.parseEntity(faq)),
      categories: [...new Set(categories.map((faq) => faq.category))],
    });
  }
}
