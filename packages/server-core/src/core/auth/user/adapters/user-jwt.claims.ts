import { z } from '@pkg/shared/common';

export const userJwtClaimsSchema = z.object({
  sub: z.string(),
  authVersion: z.number().int().nonnegative(),
  roleAuthVersion: z.number().int().nonnegative(),
  roleId: z.string().min(1),
  rememberMe: z.boolean(),
  tokenUse: z.enum(['access', 'socket']),
  familyId: z.string().regex(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i),
});

export const verifiedUserJwtClaimsSchema = userJwtClaimsSchema.extend({
  exp: z.number().int().positive(),
});

export type UserJwtClaims = z.infer<typeof userJwtClaimsSchema>;
