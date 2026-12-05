import { KvStore } from '@pkg/server-core/kv-store';

import { AuthKvStoreKey } from '~/modules/auth/auth.key';

export async function purgePendingAuthChallenges(kvStore: KvStore, userId: string, emailHash: string): Promise<void> {
  const emailVerificationIndex = AuthKvStoreKey.pendingEmailVerificationChallenges(userId);
  const phoneVerificationIndex = AuthKvStoreKey.pendingPhoneVerificationChallenges(userId);
  const twoFactorLoginIndex = AuthKvStoreKey.pendingTwoFactorLoginChallenges(userId);
  const passwordResetIndex = AuthKvStoreKey.pendingPasswordResetChallenges(userId);
  const [emailVerificationChallenges, phoneVerificationChallenges, twoFactorLoginChallenges, passwordResetChallenges] = await Promise.all([
    kvStore.hGetAll(emailVerificationIndex),
    kvStore.hGetAll(phoneVerificationIndex),
    kvStore.hGetAll(twoFactorLoginIndex),
    kvStore.hGetAll(passwordResetIndex),
  ]);
  const challengeKeys = [
    ...Object.keys(emailVerificationChallenges).map(AuthKvStoreKey.emailVerificationChallenge),
    ...Object.keys(phoneVerificationChallenges).map(AuthKvStoreKey.phoneVerificationChallenge),
    ...Object.keys(twoFactorLoginChallenges).map(AuthKvStoreKey.twoFactorLoginChallenge),
    ...Object.keys(passwordResetChallenges).map(AuthKvStoreKey.passwordResetChallenge),
  ];
  await Promise.all(challengeKeys.flatMap((key) => [
    kvStore.del(key),
    kvStore.del(`${key}:processing`),
    kvStore.del(`${key}:email-sent`),
  ]));
  const emailRateLimitKey = AuthKvStoreKey.emailRequestRateLimit(emailHash);
  await Promise.all([
    kvStore.del(emailVerificationIndex),
    kvStore.del(phoneVerificationIndex),
    kvStore.del(twoFactorLoginIndex),
    kvStore.del(passwordResetIndex),
    kvStore.del(`${emailRateLimitKey}:requests`),
    kvStore.del(`${emailRateLimitKey}:blocked`),
  ]);
}
