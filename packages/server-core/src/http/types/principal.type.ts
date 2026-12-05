export type AuthPrincipal
  = | {
    type: 'user'
    id: string
    tokenExpiresAt: number
    authVersion: number
    roleId: string
    roleAuthVersion: number
    roles: string[]
    permissions: string[]
    phoneNumberVerified: boolean
    twoFactorSetupRequired: boolean
    passwordExpiresAt: number | null
    tokenFamilyId: string
  }
  | {
    type: 'machine'
    id: string
  };
