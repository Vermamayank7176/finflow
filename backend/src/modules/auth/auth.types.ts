/** Role hierarchy: USER < ADMIN < SUPER_ADMIN (a super admin can do everything an admin can). */
export type Role = 'USER' | 'ADMIN' | 'SUPER_ADMIN';
export const ADMIN_ROLES: readonly Role[] = ['ADMIN', 'SUPER_ADMIN'];
export const isAdminRole = (role: string | undefined | null): boolean => role === 'ADMIN' || role === 'SUPER_ADMIN';

/** The authenticated identity attached to a request. The ONLY source of truth for "who". */
export interface AuthContext {
  userId: string;
  role: Role;
  sessionId: string;
}
