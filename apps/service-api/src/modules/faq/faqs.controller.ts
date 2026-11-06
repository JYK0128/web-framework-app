import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, SwaggerApiResponse } from '@pkg/server-core/http/decorators';
import type { Request } from 'express';

import { FaqChatQuery } from '~/modules/faq/faq-chat.query';
import { FaqChatRequestDto } from '~/modules/faq/faq-chat.request.dto';
import { FaqChatResponseDto } from '~/modules/faq/faq-chat.response.dto';
import { GetFaqQuery } from '~/modules/faq/get-faq.query';
import { GetFaqRequestDto } from '~/modules/faq/get-faq.request.dto';
import { GetFaqResponseDto } from '~/modules/faq/get-faq.response.dto';
import { GetFaqsQuery } from '~/modules/faq/get-faqs.query';
import { GetPublicFaqsRequestDto } from '~/modules/faq/get-public-faqs.request.dto';
import { GetPublicFaqsResponseDto } from '~/modules/faq/get-public-faqs.response.dto';

@ApiTags('faqs')
@Public()
@Controller('faqs')
export class FaqsController {
  constructor(private readonly queryBus: QueryBus) {}

  @ApiOperation({ summary: 'FAQ 자료에 근거한 AI 답변' })
  @SwaggerApiResponse(FaqChatResponseDto)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('chat')
  @HttpCode(HttpStatus.OK)
  chat(@Req() request: Request, @Body() input: FaqChatRequestDto): Promise<FaqChatResponseDto> {
    // Questions can contain personal details; do not retain chat text in general request logs.
    request.body = {};
    return this.queryBus.execute(new FaqChatQuery(FaqChatRequestDto.parse(input).validate()));
  }

  @ApiOperation({ summary: '공개 FAQ 목록 조회' })
  @SwaggerApiResponse(GetPublicFaqsResponseDto)
  @Get()
  getFaqs(@Query() query: GetPublicFaqsRequestDto): Promise<GetPublicFaqsResponseDto> {
    return this.queryBus.execute(new GetFaqsQuery(query));
  }

  @ApiOperation({ summary: '공개 FAQ 상세 조회' })
  @SwaggerApiResponse(GetFaqResponseDto)
  @Get(':faqId')
  getFaq(@Param('faqId') faqId: string): Promise<GetFaqResponseDto> {
    const request = GetFaqRequestDto.parse({ faqId }).validate();
    return this.queryBus.execute(new GetFaqQuery(request));
  }
}
