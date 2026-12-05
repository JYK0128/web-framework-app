import { createHash } from 'node:crypto';

import { BadRequestException, Injectable } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { LoggerService } from '@pkg/server-core/logger';

import { Faq, FaqCategory } from '~/core/database/entities/faqs';
import { FaqEmbeddingService, MINIMUM_FAQ_SIMILARITY } from '~/modules/faq/faq-embedding.service';
import { FaqItemDto } from '~/modules/faq/faq-item.dto';
import { GetFaqsQuery } from '~/modules/faq/get-faqs.query';
import { GetPublicFaqsResponseDto } from '~/modules/faq/get-public-faqs.response.dto';

const SEMANTIC_CURSOR_PREFIX = 'faq-semantic:v1:';

function semanticCursorFingerprint(search: string, category?: string): string {
  return createHash('sha256').update(JSON.stringify([search, category ?? null])).digest('base64url');
}

function encodeSemanticCursor(fingerprint: string, offset: number): string {
  return `${SEMANTIC_CURSOR_PREFIX}${Buffer.from(JSON.stringify({ fingerprint, offset })).toString('base64url')}`;
}

function decodeSemanticCursor(cursor: string, fingerprint: string): number | null {
  if (!cursor.startsWith(SEMANTIC_CURSOR_PREFIX)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor.slice(SEMANTIC_CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (
      typeof value === 'object' && value !== null
      && 'fingerprint' in value && value.fingerprint === fingerprint
      && 'offset' in value && typeof value.offset === 'number'
      && Number.isSafeInteger(value.offset) && value.offset > 0
    ) return value.offset;
  }
  catch {
    return null;
  }
  return null;
}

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
      const semanticPage = await this.getSemanticPage(input.search.trim(), input.category, input.cursor, input.limit);
      if (semanticPage) return semanticPage;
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

  private async getSemanticPage(search: string, category: FaqCategory | undefined, cursor: string | null, limit: number): Promise<GetPublicFaqsResponseDto | null> {
    const fingerprint = semanticCursorFingerprint(search, category);
    const offset = cursor ? decodeSemanticCursor(cursor, fingerprint) : 0;
    if (cursor?.startsWith(SEMANTIC_CURSOR_PREFIX) && offset === null) throw new BadRequestException('Invalid FAQ search cursor');
    if (offset === null) return null;

    try {
      const page = await this.embeddings.searchPage(search, category, limit, offset, MINIMUM_FAQ_SIMILARITY);
      if (page.totalCount === 0 && offset === 0) return null;
      const categories = await this.em.find(Faq, { isPublished: true }, { fields: ['category'], orderBy: { category: 'ASC' } });
      const hasNextPage = offset + page.items.length < page.totalCount;
      return GetPublicFaqsResponseDto.parse({
        items: page.items.map((faq) => FaqItemDto.parse(faq)),
        categories: [...new Set(categories.map((faq) => faq.category))],
        startCursor: offset > 0 ? cursor : null,
        endCursor: hasNextPage ? encodeSemanticCursor(fingerprint, offset + page.items.length) : null,
        hasNextPage,
        hasPrevPage: offset > 0,
        totalCount: page.totalCount,
      });
    }
    catch (error) {
      if (offset > 0) throw error;
      this.logger.warn('FAQ semantic search failed; using text search', {
        event: 'faq.semantic_search_fallback',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }, 'FAQ');
      return null;
    }
  }
}
