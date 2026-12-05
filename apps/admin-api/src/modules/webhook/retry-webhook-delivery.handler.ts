import { LockMode } from '@mikro-orm/core';
import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { AppEntityManager } from '@pkg/server-core/core/persistence';
import { ApplicationError } from '@pkg/shared/common';

import { WebhookDeliveryOutbox } from '~/core/database/entities/webhook-delivery-outbox.entity';
import { RetryWebhookDeliveryCommand } from '~/modules/webhook/retry-webhook-delivery.command';
import { RetryWebhookDeliveryResponseDto } from '~/modules/webhook/retry-webhook-delivery.response.dto';

@Injectable()
@CommandHandler(RetryWebhookDeliveryCommand)
export class RetryWebhookDeliveryHandler implements ICommandHandler<RetryWebhookDeliveryCommand, RetryWebhookDeliveryResponseDto> {
  constructor(private readonly em: AppEntityManager) {}

  async execute({ input }: RetryWebhookDeliveryCommand): Promise<RetryWebhookDeliveryResponseDto> {
    await this.em.transactional(async (em) => {
      const delivery = await em.findOne(WebhookDeliveryOutbox, { id: input.deliveryId }, {
        refresh: true,
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!delivery) throw new ApplicationError({ code: 'WEBHOOK_DELIVERY_NOT_FOUND', status: HttpStatus.NOT_FOUND });
      if (!delivery.failedAt || delivery.publishedAt) {
        throw new ApplicationError({ code: 'WEBHOOK_DELIVERY_NOT_RETRYABLE', status: HttpStatus.CONFLICT });
      }
      delivery.failedAt = null;
      delivery.attempts = 0;
      delivery.availableAt = new Date();
      delivery.lockToken = null;
      delivery.lockedUntil = null;
      await em.flush();
    });
    return RetryWebhookDeliveryResponseDto.ok();
  }
}
