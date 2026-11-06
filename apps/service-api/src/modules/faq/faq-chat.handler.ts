import { Injectable } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';

import { FaqChatQuery } from '~/modules/faq/faq-chat.query';
import { FaqChatResponseDto } from '~/modules/faq/faq-chat.response.dto';
import { FaqChatService } from '~/modules/faq/faq-chat.service';

@Injectable()
@QueryHandler(FaqChatQuery)
export class FaqChatHandler implements IQueryHandler<FaqChatQuery, FaqChatResponseDto> {
  constructor(private readonly chat: FaqChatService) {}

  execute({ input }: FaqChatQuery): Promise<FaqChatResponseDto> {
    return this.chat.answer(input.question.trim());
  }
}
