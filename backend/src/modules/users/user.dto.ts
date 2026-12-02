import type { UserDoc } from './user.model';

/** Public user representation. Explicit allow-list: nothing (e.g. passwordHash) leaks by accident. */
export interface UserDto {
  id: string;
  fullName: string;
  email: string;
  role: UserDoc['role'];
  status: UserDoc['status'];
  createdAt: string;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
}

export const toUserDto = (u: UserDoc): UserDto => ({
  id: u._id.toString(),
  fullName: u.fullName,
  email: u.email,
  role: u.role,
  status: u.status,
  createdAt: new Date(u.createdAt).toISOString(),
  lastLoginAt: u.lastLoginAt ? new Date(u.lastLoginAt).toISOString() : null,
  passwordChangedAt: u.passwordChangedAt ? new Date(u.passwordChangedAt).toISOString() : null,
});

export interface AdminUserDto extends UserDto {
  statusReason: string | null;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  limitsOverride: UserDoc['limitsOverride'] | null;
  updatedAt: string;
}

export const toAdminUserDto = (u: UserDoc): AdminUserDto => ({
  ...toUserDto(u),
  statusReason: u.statusReason ?? null,
  failedLoginAttempts: u.failedLoginAttempts ?? 0,
  lockedUntil: u.lockUntil && new Date(u.lockUntil) > new Date() ? new Date(u.lockUntil).toISOString() : null,
  limitsOverride: u.limitsOverride ?? null,
  updatedAt: new Date(u.updatedAt).toISOString(),
});

/** "alice.smith@example.com" → "al***th@example.com" — enough to confirm a recipient, not to harvest. */
export const maskEmail = (email: string): string => {
  const [local = '', domain = ''] = email.split('@');
  if (local.length <= 2) return `${local[0] ?? ''}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-2)}@${domain}`;
};
