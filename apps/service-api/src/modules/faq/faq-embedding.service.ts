import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { KvStore } from '@pkg/server-core/kv-store';
import { LoggerService } from '@pkg/server-core/logger';

import { FaqCategory } from '~/core/database/entities/faqs';

import { type FaqAiSettings, FaqModelClient } from './faq-model.client';

type FaqEmbeddingRow = {
  id: string | null
  category: FaqCategory | null
  question: string | null
  answer: string | null
  sortOrder: number | null
  isPublished: boolean | null
  createdAt: Date | null
  updatedAt: Date | null
  similarity: number | string
  totalCount: number | string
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

export const MINIMUM_FAQ_SIMILARITY = 0.35;

const DIMENSIONS = 1_536;
const INDEX_BATCH_SIZE = 4;
const INDEX_LOCK_KEY = 'service-api:faq:embedding-index-lock';
const INDEX_LOCK_TTL_SECONDS = 600;
const MAX_EMBEDDING_INPUT_CHARACTERS = 1_400;
const EMBEDDING_CHUNK_OVERLAP_CHARACTERS = 120;
const FAQ_CONTENT_HASH_SQL = `md5(
  octet_length(convert_to(f."category"::text, 'UTF8'))::text || ':' || f."category"::text ||
  octet_length(convert_to(f."question", 'UTF8'))::text || ':' || f."question" ||
  octet_length(convert_to(f."answer", 'UTF8'))::text || ':' || f."answer"
)`;

@Injectable()
export class FaqEmbeddingService {
  private indexing = false;

  constructor(
    private readonly em: AppEntityManager,
    private readonly model: FaqModelClient,
    private readonly kvStore: KvStore,
    private readonly logger: LoggerService,
  ) {}

  async search(question: string, category?: FaqCategory, limit = 20, settings?: FaqAiSettings): Promise<SimilarFaq[]> {
    return (await this.searchPage(question, category, limit, 0, undefined, settings)).items;
  }

  async searchPage(question: string, category: FaqCategory | undefined, limit: number, offset: number, minimumSimilarity?: number, settings?: FaqAiSettings): Promise<{ items: SimilarFaq[], totalCount: number }> {
    const runtimeSettings = settings ?? await this.model.loadSettings();
    const embeddingModelId = this.model.embeddingModelIdFor(runtimeSettings);
    const queryEmbedding = await this.model.embedQuery(question, runtimeSettings);
    const embedding = this.toVectorLiteral(queryEmbedding);
    const categoryClause = category ? 'and f."category" = ?' : '';
    const params: unknown[] = [embedding, embeddingModelId];
    if (category) params.push(category);
    const similarityClause = minimumSimilarity === undefined ? '' : 'where "similarity" >= ?';
    if (minimumSimilarity !== undefined) params.push(minimumSimilarity);
    params.push(limit, offset);

    const em = this.em.fork();
    const rows = await em.execute<FaqEmbeddingRow[]>(`
      with ranked as (
        select f."id", f."category", f."question", f."answer",
          f."sortOrder", f."isPublished", f."createdAt", f."updatedAt",
          1 - (e."embedding" <=> ?::vector) as "similarity"
        from "faq_embedding" e
        inner join "faq" f on f."id" = e."faqId"
        where f."isPublished" = true
          and f."deletedAt" is null
          and e."model" = ?
          and e."contentHash" = ${FAQ_CONTENT_HASH_SQL}
          ${categoryClause}
      ), matched as (
        select * from ranked ${similarityClause}
      ), page as (
        select * from matched
        order by "similarity" desc, "id" asc
        limit ? offset ?
      ), total as (
        select count(*) as "totalCount" from matched
      )
      select page.*, total."totalCount"
      from total
      left join page on true
    `, params, 'all');

    const items = rows.filter((row): row is FaqEmbeddingRow & { id: string } => row.id !== null).map((row) => ({
      id: row.id,
      category: row.category!,
      question: row.question!,
      answer: row.answer!,
      sortOrder: row.sortOrder!,
      isPublished: row.isPublished!,
      createdAt: row.createdAt!,
      updatedAt: row.updatedAt!,
      similarity: Number(row.similarity),
    }));
    return {
      items,
      totalCount: rows.length > 0 ? Number(rows[0].totalCount) : 0,
    };
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async indexPendingFaqs(): Promise<void> {
    if (this.indexing) return;
    this.indexing = true;
    const lockToken = randomUUID();
    let lockAcquired = false;
    try {
      lockAcquired = await this.kvStore.setIfAbsent(INDEX_LOCK_KEY, lockToken, INDEX_LOCK_TTL_SECONDS);
      if (!lockAcquired) return;
      const settings = await this.model.loadSettings();
      if (!this.model.isEmbeddingConfigured(settings)) return;
      await this.indexBatch(settings);
    }
    catch (error) {
      this.logger.error('FAQ embedding synchronization failed', {
        event: 'faq.embedding_sync_failure',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }, 'FAQ');
    }
    finally {
      this.indexing = false;
      if (lockAcquired) {
        try {
          await this.kvStore.delIfValue(INDEX_LOCK_KEY, lockToken);
        }
        catch (error) {
          this.logger.warn('FAQ embedding synchronization lock release failed', {
            event: 'faq.embedding_lock_release_failure',
            errorName: error instanceof Error ? error.name : 'UnknownError',
          }, 'FAQ');
        }
      }
    }
  }

  private async indexBatch(settings: FaqAiSettings): Promise<void> {
    const em = this.em.fork();
    await em.execute(`
      delete from "faq_embedding_retry" r
      using "faq" f
      where f."id" = r."faqId" and f."deletedAt" is not null
    `, [], 'run');
    await em.execute(`
      delete from "faq_embedding" e
      using "faq" f
      where f."id" = e."faqId" and f."deletedAt" is not null
    `, [], 'run');
    const embeddingModelId = this.model.embeddingModelIdFor(settings);
    const pending = await em.execute<FaqIndexRow[]>(`
      select f."id", f."category", f."question", f."answer"
      from "faq" f
      left join "faq_embedding" e on e."faqId" = f."id"
      left join "faq_embedding_retry" r on r."faqId" = f."id"
      where f."isPublished" = true
        and f."deletedAt" is null
        and (
          e."faqId" is null
          or e."contentHash" <> ${FAQ_CONTENT_HASH_SQL}
          or e."model" <> ?
        )
        and (
          r."faqId" is null
          or r."contentHash" <> ${FAQ_CONTENT_HASH_SQL}
          or r."model" <> ?
          or f."updatedAt" > r."updatedAt"
          or r."retryAt" <= now()
        )
      order by f."updatedAt" asc
      limit ?
    `, [embeddingModelId, embeddingModelId, INDEX_BATCH_SIZE], 'all');

    let vectors: (number[] | null)[];
    const itemFailures = new Map<string, unknown>();
    try {
      vectors = await this.embedFaqs(pending, settings);
    }
    catch (error) {
      this.logger.warn('FAQ embedding batch failed; retrying items individually', {
        event: 'faq.embedding_batch_fallback',
        count: pending.length,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      }, 'FAQ');
      vectors = await Promise.all(pending.map(async (faq) => {
        try {
          return (await this.embedFaqs([faq], settings))[0] ?? null;
        }
        catch (itemError) {
          itemFailures.set(faq.id, itemError);
          return null;
        }
      }));
    }

    for (const [index, faq] of pending.entries()) {
      const vector = vectors[index];
      if (!vector) {
        await this.recordEmbeddingFailure(
          em,
          faq,
          embeddingModelId,
          itemFailures.get(faq.id) ?? new Error('Embedding provider returned no vector'),
        );
        continue;
      }
      const contentHash = this.contentHash(faq);
      try {
        const embedding = this.toVectorLiteral(vector);
        await em.execute(`
          insert into "faq_embedding" ("faqId", "contentHash", "model", "embedding", "updatedAt")
          values (?, ?, ?, ?::vector(${DIMENSIONS}), now())
          on conflict ("faqId") do update set
            "contentHash" = excluded."contentHash",
            "model" = excluded."model",
            "embedding" = excluded."embedding",
            "updatedAt" = now()
        `, [faq.id, contentHash, embeddingModelId, embedding], 'run');
      }
      catch (error) {
        await this.recordEmbeddingFailure(em, faq, embeddingModelId, error);
        continue;
      }

      await em.execute('delete from "faq_embedding_retry" where "faqId" = ?', [faq.id], 'run');
    }
  }

  private async recordEmbeddingFailure(em: AppEntityManager, faq: FaqIndexRow, model: string, error: unknown): Promise<void> {
    const contentHash = this.contentHash(faq);
    await em.execute(`
      insert into "faq_embedding_retry" ("faqId", "contentHash", "model", "attempts", "retryAt", "updatedAt")
      values (?, ?, ?, 1, now() + interval '60 seconds', now())
      on conflict ("faqId") do update set
        "contentHash" = excluded."contentHash",
        "model" = excluded."model",
        "attempts" = case
          when "faq_embedding_retry"."contentHash" = excluded."contentHash" and "faq_embedding_retry"."model" = excluded."model"
            then least("faq_embedding_retry"."attempts" + 1, 7)
          else 1
        end,
        "retryAt" = now() + case
          when "faq_embedding_retry"."contentHash" = excluded."contentHash" and "faq_embedding_retry"."model" = excluded."model"
            then least(3600, 60 * power(2, least("faq_embedding_retry"."attempts", 6)))
          else 60
        end * interval '1 second',
        "updatedAt" = now()
    `, [faq.id, contentHash, model], 'run');
    this.logger.warn('FAQ embedding item failed', {
      event: 'faq.embedding_item_failure',
      faqId: faq.id,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    }, 'FAQ');
  }

  private async embedFaqs(faqs: FaqIndexRow[], settings: FaqAiSettings): Promise<number[][]> {
    const chunks = faqs.flatMap((faq, faqIndex) => this.getEmbeddingChunks(faq).map((chunk) => ({ ...chunk, faqIndex })));
    const embeddings = await this.model.embedDocuments(chunks.map(({ content }) => content), settings);
    const grouped = faqs.map((): { vector: number[], weight: number }[] => []);
    for (const [index, chunk] of chunks.entries()) {
      grouped[chunk.faqIndex].push({ vector: embeddings[index], weight: chunk.weight });
    }
    return grouped.map((vectors) => aggregateEmbeddings(vectors));
  }

  private getEmbeddingChunks(faq: FaqIndexRow): { content: string, weight: number }[] {
    const prefix = `카테고리: ${faq.category}\n질문: ${faq.question}\n답변 일부:\n`;
    const answer = Array.from(faq.answer);
    const availableAnswerCharacters = MAX_EMBEDDING_INPUT_CHARACTERS - Array.from(prefix).length;
    const step = availableAnswerCharacters - EMBEDDING_CHUNK_OVERLAP_CHARACTERS;
    const chunks: { content: string, weight: number }[] = [];
    let processedUntil = 0;
    for (let start = 0; start < answer.length; start += step) {
      const end = Math.min(start + availableAnswerCharacters, answer.length);
      chunks.push({ content: `${prefix}${answer.slice(start, end).join('')}`, weight: end - processedUntil });
      processedUntil = end;
    }
    return chunks;
  }

  private contentHash(faq: Pick<FaqIndexRow, 'category' | 'question' | 'answer'>): string {
    const fields = [faq.category, faq.question, faq.answer];
    const content = fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`).join('');
    // eslint-disable-next-line sonarjs/hashing -- This checksum only detects FAQ content changes; it is not a security hash.
    return createHash('md5').update(content).digest('hex');
  }

  private toVectorLiteral(values: number[]): string {
    if (values.length !== DIMENSIONS) throw new Error(`Expected ${DIMENSIONS} embedding values`);
    return `[${values.join(',')}]`;
  }
}

function aggregateEmbeddings(chunks: { vector: number[], weight: number }[]): number[] {
  if (chunks.length === 0) throw new Error('FAQ embedding produced no chunks');
  const aggregate = Array.from({ length: DIMENSIONS }, () => 0);
  let totalWeight = 0;
  for (const { vector, weight } of chunks) {
    const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
    if (!Number.isFinite(magnitude) || magnitude === 0) throw new Error('FAQ embedding produced an invalid vector magnitude');
    for (let index = 0; index < DIMENSIONS; index += 1) aggregate[index] += (vector[index] / magnitude) * weight;
    totalWeight += weight;
  }
  const magnitude = Math.sqrt(aggregate.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0 || totalWeight === 0) throw new Error('FAQ embedding aggregation failed');
  return aggregate.map((value) => value / magnitude);
}
