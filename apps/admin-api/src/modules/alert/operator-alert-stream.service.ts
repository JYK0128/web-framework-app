import { Inject, Injectable, type MessageEvent } from '@nestjs/common';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';
import { PrincipalContext } from '@pkg/server-core/http/contexts';
import { RealtimeService } from '@pkg/server-core/realtime';
import { concatMap, filter, interval, map, merge, type Observable, take, takeUntil, takeWhile, timer } from 'rxjs';

type UserPrincipal = ReturnType<PrincipalContext['ensureUser']>;

@Injectable()
export class OperatorAlertStreamService {
  constructor(
    private readonly realtime: RealtimeService,
    @Inject(USER_AUTH_SERVICE) private readonly userAuthService: IUserAuthService,
  ) {}

  stream(principal: UserPrincipal, topic: string, permission: string): Observable<MessageEvent> {
    const expiresAt = principal.passwordExpiresAt === null
      ? principal.tokenExpiresAt
      : Math.min(principal.tokenExpiresAt, principal.passwordExpiresAt);
    const tokenExpiry = timer(Math.max(0, expiresAt - Date.now()));
    const revoked = interval(30_000).pipe(
      concatMap(() => this.canReceive(principal, permission)),
      filter((valid) => !valid),
      take(1),
    );

    return this.realtime.streamSSE(topic).pipe(
      concatMap(async (event) => ({ event, valid: await this.canReceive(principal, permission) })),
      takeWhile(({ valid }) => valid),
      map(({ event }) => event),
      takeUntil(merge(tokenExpiry, revoked)),
    );
  }

  private async canReceive(principal: UserPrincipal, permission: string): Promise<boolean> {
    const user = await this.userAuthService.getAuthenticatedUser(principal);
    return user?.role?.permissions.includes(permission) ?? false;
  }
}
