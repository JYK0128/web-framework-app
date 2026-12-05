import { Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { InternalClient } from '@pkg/server-core/http/internal-client';

import { CreateOAuthIconPresignedUrlCommand } from '~/modules/system-config/oauth/create-oauth-icon-presigned-url.command';
import { CreateOAuthIconPresignedUrlResponseDto } from '~/modules/system-config/oauth/create-oauth-icon-presigned-url.response.dto';

@Injectable()
@CommandHandler(CreateOAuthIconPresignedUrlCommand)
export class CreateOAuthIconPresignedUrlHandler implements ICommandHandler<CreateOAuthIconPresignedUrlCommand, CreateOAuthIconPresignedUrlResponseDto> {
  constructor(private readonly internalClient: InternalClient) {}

  async execute(command: CreateOAuthIconPresignedUrlCommand): Promise<CreateOAuthIconPresignedUrlResponseDto> {
    const result = await this.internalClient.fetch<{ filename: string, fileUrl: string, uploadId: string, expiresInSeconds: number }>('/internal/system-config/oauth-icons/presigned-url', { method: 'POST', body: command.input });
    return CreateOAuthIconPresignedUrlResponseDto.parse({
      ...result,
      uploadUrl: `/api/v1/uploads/oauth-icons/${result.filename}`,
      method: 'PUT',
      fields: {},
    });
  }
}
