import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { CreatePhoneVerificationHandler } from '~/modules/auth/phone-verification/create-phone-verification.handler';
import { AuthPhoneVerificationController } from '~/modules/auth/phone-verification/phone-verification.controller';
import { VerifyPhoneNumberHandler } from '~/modules/auth/phone-verification/verify-phone-number.handler';

@Module({
  controllers: [AuthPhoneVerificationController],
  imports: [CqrsModule],
  providers: [CreatePhoneVerificationHandler, VerifyPhoneNumberHandler],
})
export class AuthPhoneVerificationModule {}
