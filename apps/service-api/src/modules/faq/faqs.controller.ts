import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, SwaggerApiResponse } from '@pkg/server-core/http/decorators';

import { FaqChatQuery } from '~/modules/faq/faq-chat.query';
import { FaqChatRequestDto } from '~/modules/faq/faq-chat.request.dto';
import { FaqChatResponseDto } from '~/modules/faq/faq-chat.response.dto';
import { FaqRequestRateLimitGuard } from '~/modules/faq/faq-request-rate-limit.guard';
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
  @UseGuards(FaqRequestRateLimitGuard)
  @Post('chat')
  @HttpCode(HttpStatus.OK)
  chat(@Body() input: FaqChatRequestDto): Promise<FaqChatResponseDto> {
    return this.queryBus.execute(new FaqChatQuery(FaqChatRequestDto.parse(input).validate()));
  }

  @ApiOperation({ summary: '공개 FAQ 목록 조회' })
  @SwaggerApiResponse(GetPublicFaqsResponseDto)
  @UseGuards(FaqRequestRateLimitGuard)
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
