import { createHash } from 'node:crypto';

import { hash } from '@pkg/shared/server';

import { SERVICE_ID } from '~/app.config';

export const AuthKvStoreKey = {
  emailRequestRateLimit: (emailHash: string) => `${SERVICE_ID}:auth_email_request_limit:${hash(emailHash)}`,
  emailVerificationChallenge: (challengeId: string) => `${SERVICE_ID}:auth_email_verification:${challengeId}`,
  pendingEmailVerificationChallenges: (userId: string) => `${SERVICE_ID}:auth_email_verification_by_user:${userId}`,
  phoneVerificationChallenge: (identityVerificationId: string) => `${SERVICE_ID}:auth_phone_verification:${identityVerificationId}`,
  pendingPhoneVerificationChallenges: (userId: string) => `${SERVICE_ID}:auth_phone_verification_by_user:${userId}`,
  passwordResetChallenge: (challengeId: string) => `${SERVICE_ID}:auth_password_reset:${challengeId}`,
  pendingPasswordResetChallenges: (userId: string) => `${SERVICE_ID}:auth_password_reset_by_user:${userId}`,
  twoFactorLoginChallenge: (token: string) => `${SERVICE_ID}:auth_2fa_login_challenge:${hash(token)}`,
  pendingTwoFactorLoginChallenges: (userId: string) => `${SERVICE_ID}:auth_2fa_login_challenge_by_user:${userId}`,
} as const;

export function authEmailIdentityLockKey(emailHash: string): string {
  return createHash('sha256').update(`oauth-email:${emailHash}`).digest('hex');
}
