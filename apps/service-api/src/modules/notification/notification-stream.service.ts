import { Inject, Injectable } from '@nestjs/common';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { UserNotificationCreatedEvent } from '@pkg/server-core/event-broker/events';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { RealtimeService } from '@pkg/server-core/realtime';
import { ServicePermission } from '@pkg/shared';
import { concatMap, filter, interval, map, merge, take, takeUntil, takeWhile, timer } from 'rxjs';

type UserPrincipal = ReturnType<PrincipalContext['ensureUser']>;

@Injectable()
export class NotificationStreamService {
  constructor(
    private readonly realtime: RealtimeService,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
  ) {}

  publish(event: UserNotificationCreatedEvent): Promise<number> {
    return this.realtime.publishSSE(this.topic(event.userId), {
      type: 'notification.created',
      data: event.notification,
    });
  }

  stream(principal: UserPrincipal) {
    const expiresAt = principal.passwordExpiresAt === null
      ? principal.tokenExpiresAt
      : Math.min(principal.tokenExpiresAt, principal.passwordExpiresAt);
    const tokenExpiry = timer(Math.max(0, expiresAt - Date.now()));
    const revoked = interval(30_000).pipe(
      concatMap(() => this.validatePrincipal(principal)),
      filter(({ valid }) => !valid),
      take(1),
    );

    return this.realtime.streamSSE(this.topic(principal.id)).pipe(
      concatMap(async (event) => ({ event, ...await this.validatePrincipal(principal) })),
      takeWhile(({ valid }) => valid),
      filter(({ event, canAccessSupport }) => canAccessSupport || !isSupportNotification(event.data)),
      map(({ event }) => event),
      takeUntil(merge(tokenExpiry, revoked)),
    );
  }

  private async validatePrincipal(principal: UserPrincipal): Promise<{ valid: boolean, canAccessSupport: boolean }> {
    const user = await this.userAuthService.getAuthenticatedUser(principal);
    return {
      valid: user !== null,
      canAccessSupport: user?.role?.permissions.includes(ServicePermission.support.read.code) ?? false,
    };
  }

  private topic(userId: string): string {
    return `notification:user:${userId}`;
  }
}

function isSupportNotification(data: unknown): boolean {
  return typeof data === 'object'
    && data !== null
    && 'kind' in data
    && data.kind === 'support.reply';
}
