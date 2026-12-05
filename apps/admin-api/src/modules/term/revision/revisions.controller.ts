import { Controller, Get, Param, Query } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permissions, SwaggerApiResponse, UserAuth } from '@pkg/server-core/http/decorators';
import { AdminPermission } from '@pkg/shared';

import { GetTermRevisionsQuery } from '~/modules/term/revision/get-term-revisions.query';
import { GetTermRevisionsRequestDto } from '~/modules/term/revision/get-term-revisions.request.dto';
import { GetTermRevisionsResponseDto } from '~/modules/term/revision/get-term-revisions.response.dto';

@ApiTags('terms')
@UserAuth()
@Controller('terms')
export class TermRevisionsController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get('groups/:groupId/revisions')
  @Permissions(AdminPermission.terms.read)
  @ApiOperation({ summary: '게시된 약관 개정 이력 조회', operationId: 'TermsController_getRevisions_v1' })
  @SwaggerApiResponse(GetTermRevisionsResponseDto)
  getRevisions(@Param('groupId') groupId: string, @Query() dto: GetTermRevisionsRequestDto): Promise<GetTermRevisionsResponseDto> {
    return this.queryBus.execute(new GetTermRevisionsQuery({ groupId, dto }));
  }
}
