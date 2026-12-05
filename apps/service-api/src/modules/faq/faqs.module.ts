import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { CreateFaqHandler } from '~/modules/faq/create-faq.handler';
import { DeleteFaqHandler } from '~/modules/faq/delete-faq.handler';
import { FaqChatHandler } from '~/modules/faq/faq-chat.handler';
import { FaqChatService } from '~/modules/faq/faq-chat.service';
import { FaqEmbeddingService } from '~/modules/faq/faq-embedding.service';
import { FaqModelClient } from '~/modules/faq/faq-model.client';
import { FaqRequestRateLimitGuard } from '~/modules/faq/faq-request-rate-limit.guard';
import { FaqsController } from '~/modules/faq/faqs.controller';
import { InternalFaqsController } from '~/modules/faq/faqs-internal.controller';
import { GetFaqHandler } from '~/modules/faq/get-faq.handler';
import { GetFaqsHandler } from '~/modules/faq/get-faqs.handler';
import { GetInternalFaqsHandler } from '~/modules/faq/get-internal-faqs.handler';
import { UpdateFaqHandler } from '~/modules/faq/update-faq.handler';
import { SystemConfigsModule } from '~/modules/system-config/system-configs.module';

@Module({
  imports: [CqrsModule, SystemConfigsModule],
  controllers: [FaqsController, InternalFaqsController],
  providers: [FaqChatHandler, FaqRequestRateLimitGuard, FaqChatService, FaqEmbeddingService, FaqModelClient, GetFaqHandler, GetFaqsHandler, GetInternalFaqsHandler, CreateFaqHandler, UpdateFaqHandler, DeleteFaqHandler],
})
export class FaqsModule {}
