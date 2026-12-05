import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { OperatorAlertStreamService } from '~/modules/alert/operator-alert-stream.service';
import { QnaAlertsController } from '~/modules/alert/qna-alerts.controller';
import { QnaCreatedAlertHandler } from '~/modules/alert/qna-created-alert.handler';
import { SupportAlertsController } from '~/modules/alert/support-alerts.controller';

@Module({
  imports: [CqrsModule],
  controllers: [QnaAlertsController, SupportAlertsController],
  providers: [OperatorAlertStreamService, QnaCreatedAlertHandler],
})
export class AlertsModule {}
