import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApplicationError, TimeUtil, withRetry } from '@pkg/shared/common';
import { z } from 'zod';

import { createExternalHttpClient } from '#http/external-http-client';

import { PHONE_IDENTITY_MODULE_OPTIONS, type PhoneIdentityModuleOptions } from '../phone-identity.interface';

const verificationSchema = z.object({
  id: z.string(),
  status: z.string(),
  verifiedCustomer: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    phoneNumber: z.string().optional(),
    ci: z.string().optional(),
    di: z.string().optional(),
  }).nullish(),
});

@Injectable()
export class PortOneAdapter {
  private readonly client = createExternalHttpClient();

  constructor(@Inject(PHONE_IDENTITY_MODULE_OPTIONS) private readonly options: PhoneIdentityModuleOptions) {}

  async fetchVerification(identityVerificationId: string) {
    let result: z.infer<typeof verificationSchema>;
    try {
      result = await withRetry(async () => {
        const response = await this.client.get<unknown>(`https://api.portone.io/identity-verifications/${encodeURIComponent(identityVerificationId)}`, {
          headers: { Authorization: `PortOne ${this.options.apiSecret}` },
          timeout: TimeUtil.ms.second(this.options.requestTimeoutSeconds ?? 10),
        });
        if (response.status >= 500) throw new Error(`PortOne server error: ${response.status}`);
        if (response.status < 200 || response.status >= 300) throw new ApplicationError({ code: 'IDENTITY_VERIFICATION_FAILED', status: HttpStatus.BAD_REQUEST });
        const parsed = verificationSchema.safeParse(response.data);
        if (!parsed.success) {
          throw new ApplicationError({ code: 'IDENTITY_VERIFICATION_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
        }
        return parsed.data;
      }, {
        ...this.options.retry,
        shouldRetry: this.options.retry?.shouldRetry ?? ((error) => !(error instanceof ApplicationError)),
      });
    }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw ApplicationError.from(error, { code: 'IDENTITY_VERIFICATION_PROVIDER_ERROR', status: HttpStatus.BAD_GATEWAY });
    }
    return result;
  }
}
