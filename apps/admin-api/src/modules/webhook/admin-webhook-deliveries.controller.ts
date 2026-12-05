import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permissions, SwaggerApiResponse, UserAuth } from '@pkg/server-core/http/decorators';
import { AdminPermission } from '@pkg/shared';

import { GetFailedWebhookDeliveriesQuery } from '~/modules/webhook/get-failed-webhook-deliveries.query';
import { GetFailedWebhookDeliveriesRequestDto } from '~/modules/webhook/get-failed-webhook-deliveries.request.dto';
import { GetFailedWebhookDeliveriesResponseDto } from '~/modules/webhook/get-failed-webhook-deliveries.response.dto';
import { RetryWebhookDeliveryCommand } from '~/modules/webhook/retry-webhook-delivery.command';
import { RetryWebhookDeliveryRequestDto } from '~/modules/webhook/retry-webhook-delivery.request.dto';
import { RetryWebhookDeliveryResponseDto } from '~/modules/webhook/retry-webhook-delivery.response.dto';

@ApiTags('webhooks')
@UserAuth()
@Controller('webhooks')
export class AdminWebhookDeliveriesController {
  constructor(private readonly commandBus: CommandBus, private readonly queryBus: QueryBus) {}

  @Get('failed-deliveries')
  @Permissions(AdminPermission.system.update)
  @SwaggerApiResponse(GetFailedWebhookDeliveriesResponseDto)
  @ApiOperation({ summary: '실패한 웹훅 전달 조회', operationId: 'WebhooksController_getFailedDeliveries_v1' })
  getFailedDeliveries(@Query() input: GetFailedWebhookDeliveriesRequestDto): Promise<GetFailedWebhookDeliveriesResponseDto> {
    return this.queryBus.execute(new GetFailedWebhookDeliveriesQuery(input));
  }

  @Post('failed-deliveries/:deliveryId/retry')
  @Permissions(AdminPermission.system.update)
  @HttpCode(HttpStatus.OK)
  @SwaggerApiResponse(RetryWebhookDeliveryResponseDto)
  @ApiOperation({ summary: '실패한 웹훅 전달 재시도', operationId: 'WebhooksController_retryFailedDelivery_v1' })
  retryFailedDelivery(@Param('deliveryId') deliveryId: string): Promise<RetryWebhookDeliveryResponseDto> {
    const input = RetryWebhookDeliveryRequestDto.parse({ deliveryId }).validate();
    return this.commandBus.execute(new RetryWebhookDeliveryCommand(input));
  }
}
