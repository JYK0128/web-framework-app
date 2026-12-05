import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { AdminQnaCreatedEvent } from '@pkg/server-core/event-broker/events';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { QnaPriority, QnaStatus } from '@pkg/shared/constants';

import { User } from '~/core/database/entities/auth';
import { Qna } from '~/core/database/entities/qna';
import { EventOutboxService } from '~/core/event-outbox.service';
import { CreateOwnQnaCommand } from '~/modules/qna/create-own-qna.command';
import { CreateQnaResponseDto } from '~/modules/qna/create-qna.response.dto';
import { QnaCreatedEvent } from '~/modules/qna/qna-created.event';

@CommandHandler(CreateOwnQnaCommand)
export class CreateOwnQnaHandler implements ICommandHandler<CreateOwnQnaCommand, CreateQnaResponseDto> {
  constructor(private readonly em: AppEntityManager, private readonly principal: PrincipalContext, private readonly outbox: EventOutboxService) {}
  async execute({ input }: CreateOwnQnaCommand): Promise<CreateQnaResponseDto> {
    const principal = this.principal.ensureUser();
    const user = await this.em.findOneOrFail(User, { id: principal.id }, { populate: ['profile'] });
    const qna = this.em.create(Qna, {
      ...input,
      user,
      priority: input.priority ?? QnaPriority.NORMAL,
      status: QnaStatus.OPEN,
    });
    this.em.persist(qna);
    this.outbox.enqueue(this.em, new AdminQnaCreatedEvent(qna.id, qna.title, qna.priority, qna.createdAt.toISOString()));
    this.outbox.enqueue(this.em, new QnaCreatedEvent(qna.id, qna.priority));
    await this.em.flush();
    return CreateQnaResponseDto.parseEntity(qna);
  }
}
