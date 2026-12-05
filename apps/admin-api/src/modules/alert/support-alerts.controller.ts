import { Controller, type MessageEvent, Sse } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { Permissions, UserAuth } from '@pkg/server-core/http/decorators';
import { AdminPermission } from '@pkg/shared';
import type { Observable } from 'rxjs';

import { SUPPORT_UNANSWERED_ALERT_TOPIC } from '~/modules/alert/alerts.constants';
import { OperatorAlertStreamService } from '~/modules/alert/operator-alert-stream.service';

@ApiTags('support')
@UserAuth()
@Controller('support')
export class SupportAlertsController {
  constructor(private readonly principalContext: PrincipalContext, private readonly alertStream: OperatorAlertStreamService) {}

  @ApiOperation({ summary: undefined, operationId: 'SupportController_notifications_v1' })
  @Sse('notifications/events') @Permissions(AdminPermission.support.read)
  notifications(): Observable<MessageEvent> {
    return this.alertStream.stream(this.principalContext.ensureUser(), SUPPORT_UNANSWERED_ALERT_TOPIC, AdminPermission.support.read.code);
  }
}
