import { Inject, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type IUserAuthService, USER_AUTH_SERVICE } from '@pkg/server-core/auth';

import { SocketTokenCommand } from '~/modules/auth/session/socket-token.command';
import { SocketTokenResponseDto } from '~/modules/auth/session/socket-token.response.dto';

@Injectable()
@CommandHandler(SocketTokenCommand)
export class SocketTokenHandler implements ICommandHandler<SocketTokenCommand, SocketTokenResponseDto> {
  constructor(@Inject(USER_AUTH_SERVICE) private readonly auth: IUserAuthService) {}
  async execute(command: SocketTokenCommand): Promise<SocketTokenResponseDto> {
    return SocketTokenResponseDto.parse({ socketToken: await this.auth.issueSocketToken(command.userId, command.familyId) });
  }
}
