import { Query } from '@nestjs/cqrs';

import type { FaqChatRequestDto } from '~/modules/faq/faq-chat.request.dto';
import { FaqChatResponseDto } from '~/modules/faq/faq-chat.response.dto';

export class FaqChatQuery extends Query<FaqChatResponseDto> {
  constructor(public readonly input: FaqChatRequestDto) {
    super();
  }
}
