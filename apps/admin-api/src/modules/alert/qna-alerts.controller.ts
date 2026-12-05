import { Controller, type MessageEvent, Sse } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { Permissions, UserAuth } from '@pkg/server-core/http/decorators';
import { AdminPermission } from '@pkg/shared';
import type { Observable } from 'rxjs';

import { QNA_CREATED_ALERT_TOPIC } from '~/modules/alert/alerts.constants';
import { OperatorAlertStreamService } from '~/modules/alert/operator-alert-stream.service';

@ApiTags('qna')
@UserAuth()
@Controller('qna')
export class QnaAlertsController {
  constructor(private readonly principalContext: PrincipalContext, private readonly alertStream: OperatorAlertStreamService) {}

  @Sse('notifications/events')
  @Permissions(AdminPermission.qna.read)
  @ApiExcludeEndpoint()
  notifications(): Observable<MessageEvent> {
    return this.alertStream.stream(this.principalContext.ensureUser(), QNA_CREATED_ALERT_TOPIC, AdminPermission.qna.read.code);
  }
}
