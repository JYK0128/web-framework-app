import type { Opt, Rel } from '@mikro-orm/core';
import { Entity, ManyToOne, Property, Unique } from '@mikro-orm/decorators/legacy';

import { User } from '~/core/database/entities/auth/user.entity';
import { BaseEntity } from '~/core/database/entities/base.entity';

@Entity({ tableName: 'twoFactor' })
@Unique({ name: 'twoFactor_user_unique', properties: ['user'] })
export class TwoFactor extends BaseEntity {
  @Property({ type: 'string' })
  secret!: string;

  @Property({ type: 'boolean', default: false })
  verified: Opt<boolean> = false;

  @Property({ type: 'integer', nullable: true })
  lastUsedStep: Opt<number> | null = null;

  @Property({ type: 'integer', default: 0 })
  failedVerificationCount: Opt<number> = 0;

  @Property({ type: 'timestamp', nullable: true })
  lockedUntil: Opt<Date> | null = null;

  @Property({ type: 'boolean', persist: false })
  get isLocked(): Opt<boolean> {
    return this.isLockedAt(new Date());
  }

  @Property({ type: 'boolean', persist: false })
  get isLockExpired(): Opt<boolean> {
    return this.hasExpiredLockAt(new Date());
  }

  isLockedAt(now: Date): boolean {
    return this.lockedUntil !== null && this.lockedUntil > now;
  }

  private hasExpiredLockAt(now: Date): boolean {
    return this.lockedUntil !== null && this.lockedUntil <= now;
  }

  recordVerificationFailure(now: Date, maxAttempts: number, lockDurationMilliseconds: number): void {
    this.failedVerificationCount = this.hasExpiredLockAt(now) ? 1 : this.failedVerificationCount + 1;
    this.lockedUntil = this.failedVerificationCount >= maxAttempts
      ? new Date(now.getTime() + lockDurationMilliseconds)
      : null;
  }

  resetVerificationFailures(): void {
    this.failedVerificationCount = 0;
    this.lockedUntil = null;
  }

  @ManyToOne(() => User, { deleteRule: 'cascade' })
  user!: Rel<User>;
}
