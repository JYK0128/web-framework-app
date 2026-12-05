import { Command } from '@nestjs/cqrs';

import type { CreatePhoneVerificationRequestDto } from '~/modules/auth/phone-verification/create-phone-verification.request.dto';
import type { CreatePhoneVerificationResponseDto } from '~/modules/auth/phone-verification/create-phone-verification.response.dto';

export class CreatePhoneVerificationCommand extends Command<CreatePhoneVerificationResponseDto> {
  constructor(public readonly input: CreatePhoneVerificationRequestDto) {
    super();
  }
}
