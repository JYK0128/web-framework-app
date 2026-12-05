import { Command } from '@nestjs/cqrs';

import type { SocketTokenResponseDto } from '~/modules/auth/session/socket-token.response.dto';

export class SocketTokenCommand extends Command<SocketTokenResponseDto> {
  constructor(public readonly userId: string, public readonly familyId: string) { super(); }
}
