import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { LoggerService } from '@pkg/server-core/logger';

import { FaqCategory } from '~/core/database/entities/faqs';

import { FaqModelClient } from './faq-model.client';

type FaqEmbeddingRow = {
  id: string
  category: FaqCategory
  question: string
  answer: string
  sortOrder: number
  isPublished: boolean
  createdAt: Date
  updatedAt: Date
  similarity: number | string
};

type FaqIndexRow = {
  id: string
  category: FaqCategory
  question: string
  answer: string
};

export type SimilarFaq = {
  id: string
  category: FaqCategory
  question: string
  answer: string
  similarity: number
};

const DIMENSIONS = 1_536;
const INDEX_BATCH_SIZE = 4;

@Injectable()
export class FaqEmbeddingService {
  private indexing = false;

  constructor(
    private readonly em: AppEntityManager,
    private readonly model: FaqModelClient,
    private readonly logger: LoggerService,
  ) {}

  async search(question: string, category?: FaqCategory, limit = 20): Promise<SimilarFaq[]> {
    const queryEmbedding = await this.model.embedQuery(question);
    const embedding = this.toVectorLiteral(queryEmbedding);
    const categoryClause = category ? 'and f."category" = ?' : '';
    const params: unknown[] = [embedding, await this.model.getEmbeddingModelId()];
    if (category) params.push(category);
    params.push(embedding, Math.min(limit, 20));

    const em = this.em.fork();
    const rows = await em.execute<FaqEmbeddingRow[]>(`
      select f."id", f."category", f."question", f."answer",
        f."sortOrder", f."isPublished", f."createdAt", f."updatedAt",
        1 - (e."embedding" <=> ?::vector) as "similarity"
      from "faq_embedding" e
      inner join "faq" f on f."id" = e."faqId"
      where f."isPublished" = true
        and f."deletedAt" is null
        and e."model" = ?
        ${categoryClause}
      order by e."embedding" <=> ?::vector
      limit ?
    `, params, 'all');

    return rows.map((row) => ({ ...row, similarity: Number(row.similarity) }));
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async indexPendingFaqs(): Promise<void> {
    if (this.indexing || !await this.model.isEmbeddingConfigured()) return;
    this.indexing = true;
    try {
      await this.indexBatch();
    }
    catch (error) {
      this.logger.error('FAQ embedding synchronization failed', {
        event: 'faq.embedding_sync_failure',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }, 'FAQ');
    }
    finally {
      this.indexing = false;
    }
  }

  private async indexBatch(): Promise<void> {
    const em = this.em.fork();
    const embeddingModelId = await this.model.getEmbeddingModelId();
    const pending = await em.execute<FaqIndexRow[]>(`
      select f."id", f."category", f."question", f."answer"
      from "faq" f
      left join "faq_embedding" e on e."faqId" = f."id"
      where f."isPublished" = true
        and f."deletedAt" is null
        and (
          e."faqId" is null
          or e."contentHash" <> md5(f."category"::text || E'\\n' || f."question" || E'\\n' || f."answer")
          or e."model" <> ?
        )
      order by f."updatedAt" asc
      limit ?
    `, [embeddingModelId, INDEX_BATCH_SIZE], 'all');

    for (const faq of pending) {
      const content = this.getEmbeddingContent(faq);
      const embedding = this.toVectorLiteral(await this.model.embedDocument(content));
      await em.execute(`
        insert into "faq_embedding" ("faqId", "contentHash", "model", "embedding", "updatedAt")
        values (?, ?, ?, ?::vector(${DIMENSIONS}), now())
        on conflict ("faqId") do update set
          "contentHash" = excluded."contentHash",
          "model" = excluded."model",
          "embedding" = excluded."embedding",
          "updatedAt" = now()
      `, [faq.id, this.contentHash(faq), embeddingModelId, embedding], 'run');
    }
  }

  private getEmbeddingContent(faq: Pick<FaqIndexRow, 'category' | 'question' | 'answer'>): string {
    return `카테고리: ${faq.category}\n질문: ${faq.question}\n답변: ${faq.answer}`;
  }

  private contentHash(faq: Pick<FaqIndexRow, 'category' | 'question' | 'answer'>): string {
    // eslint-disable-next-line sonarjs/hashing -- This checksum only detects FAQ content changes; it is not a security hash.
    return createHash('md5').update(`${faq.category}\n${faq.question}\n${faq.answer}`).digest('hex');
  }

  private toVectorLiteral(values: number[]): string {
    if (values.length !== DIMENSIONS) throw new Error(`Expected ${DIMENSIONS} embedding values`);
    return `[${values.join(',')}]`;
  }
}
