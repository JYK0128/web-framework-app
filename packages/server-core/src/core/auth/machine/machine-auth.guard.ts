import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';

import { MACHINE_AUTH_VERIFIER, type MachineAuthVerifier } from '#core/auth/machine/machine-auth.interface';

@Injectable()
export class MachineAuthGuard implements CanActivate {
  constructor(@Inject(MACHINE_AUTH_VERIFIER) private readonly verifier: MachineAuthVerifier) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.verifier.verify(context.switchToHttp().getRequest<Request>());
    return true;
  }
}
