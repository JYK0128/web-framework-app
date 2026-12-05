import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

import { ToNumber } from '../../../decorators/to-number.decorator';
import { MAX_QUERY_LIMIT, MAX_QUERY_PAGE, type QueryBaseClass, type QueryOptions } from './query.shared';

export type PagePart = { page: number, limit: number };

export function withPage<TEntity extends object>(Base: QueryBaseClass<TEntity>, definition: { defaultLimit?: number }) {
  class PageQuery extends Base {
    @ApiPropertyOptional({ type: 'number', default: 1, maximum: MAX_QUERY_PAGE })
    @IsOptional() @ToNumber() @IsInt() @Min(1) @Max(MAX_QUERY_PAGE)
    page = 1;

    @ApiPropertyOptional({ type: 'number', default: definition.defaultLimit ?? 20, maximum: MAX_QUERY_LIMIT })
    @IsOptional() @ToNumber() @IsInt() @Min(1) @Max(MAX_QUERY_LIMIT)
    limit = definition.defaultLimit ?? 20;

    override toQuery(): QueryOptions<TEntity> {
      return { ...super.toQuery(), page: this.page, limit: this.limit };
    }
  }
  return PageQuery;
}
