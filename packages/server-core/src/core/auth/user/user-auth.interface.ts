import type { RefreshToken } from '#core/auth/user/token/stores/token.store';
import type { AuthPrincipal } from '#http/types/principal.type';

export interface AuthUser {
  id: string
  authVersion: number
  emailVerified: boolean
  phoneNumberVerified: boolean
  twoFactorEnabled: boolean
  isDeleted: boolean
  isBanned: boolean
  isLocked: boolean
  role: { id: string, code: string, permissions: string[], authVersion: number } | null
}

export interface AuthAccount {
  createdAt: Date
  password: string | null
  metadata: { passwordUpdatedAt?: Date | null, passwordHistory?: string[] } | null
}

export interface AuthReader {
  findUserById(userId: string): Promise<AuthUser | null>
  findCredentialAccount(userId: string): Promise<AuthAccount | null>
  incrementUserAuthVersion(userId: string): Promise<void>
  incrementUserAuthVersionIfCurrent(userId: string, expectedAuthVersion: number): Promise<boolean>
  getRoleAuthVersion(roleId: string): Promise<number | null>
  revokeTokenFamily(familyId: string, expiresAt: Date): Promise<void>
  isTokenFamilyRevoked(familyId: string): Promise<boolean>
  getRevokedTokenFamilies(familyIds: string[]): Promise<Set<string>>
  cleanupExpiredTokenFamilyRevocations(): Promise<void>
}

export const AUTH_READER = Symbol('AUTH_READER');
export const USER_AUTH_SERVICE = Symbol('USER_AUTH_SERVICE');
export const USER_AUTH_POLICY_OPTIONS = Symbol('USER_AUTH_POLICY_OPTIONS');
export const USER_JWT_OPTIONS = Symbol('USER_JWT_OPTIONS');

export interface UserAuthPolicyOptions {
  requireEmailVerification: boolean
  requirePhoneNumberVerification: boolean
  passwordExpirationDays: number
  passwordChangeDeferDays: number
  twoFactorRequired: boolean
}

export interface UserJwtOptions {
  secret: string
  issuer: string
  audience: string
  accessTokenTtlMinutes: number
  refreshIdleTimeoutMinutes: number
  rememberMeDays: number
  revokeOnLogin: boolean
}

export interface CreateTokenPairOptions { rememberMe?: boolean }
export interface TokenPairResult { accessToken: string, refreshToken: string }
export interface RefreshInput { refreshToken?: string, clientId?: string }
export interface LogoutInput { accessToken?: string, refreshToken?: string }

export interface IUserAuthService {
  login(user: AuthUser, options?: CreateTokenPairOptions): Promise<TokenPairResult>
  refresh(input: RefreshInput): Promise<TokenPairResult>
  issueSocketToken(userId: string, familyId: string): Promise<string>
  isTokenFamilyValid(familyId: string): Promise<boolean>
  getAuthenticatedUser(principal: Extract<AuthPrincipal, { type: 'user' }>): Promise<AuthUser | null>
  listUserTokens(userId: string): Promise<RefreshToken[]>
  logout(input: LogoutInput): Promise<void>
  revokeTokenFamily(familyId: string): Promise<void>
  revokeUserTokens(userId: string): Promise<void>
  purgeUserTokenStore(userId: string): Promise<void>
  purgeRoleTokenStore(roleId: string): Promise<void>
}

export interface UserAuthModuleOptions {
  jwt: UserJwtOptions
  policy: UserAuthPolicyOptions
}
