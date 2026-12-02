import type { RequestHandler } from 'express';
import { logger } from '../../infrastructure/logger/logger';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { setContextValues } from '../../shared/context/request-context';
import { AppError, ForbiddenError, UnauthorizedError } from '../../shared/errors/app-error';
import { userRepository } from '../users/user.repository';
import type { UserStatus } from '../users/user.model';
import { sessionRepository } from './session.repository';
import { tokenService } from './token.service';
import type { AuthContext, Role } from './auth.types';

interface AuthState {
  status: UserStatus;
  role: Role;
  tokenVersion: number;
}

const AUTH_CACHE_TTL = 60;

/** status/role/tokenVersion of a user — cached briefly; invalidated on every change. */
const loadAuthState = (userId: string) =>
  cache.getOrSet<AuthState | null>(CacheKeys.authState(userId), AUTH_CACHE_TTL, async () => {
    const u = await userRepository.findById(userId);
    return u ? { status: u.status, role: u.role, tokenVersion: u.tokenVersion } : null;
  });

const isSessionActive = async (sessionId: string, userId: string): Promise<boolean> => {
  const key = CacheKeys.sessionActive(sessionId);
  if ((await cache.get<string>(key)) === userId) return true;
  const session = await sessionRepository.findActive(sessionId, userId);
  if (!session) return false;
  await cache.set(key, userId, AUTH_CACHE_TTL);
  return true;
};

/**
 * Verifies an access token against LIVE state: signature/alg/exp/iss/aud, account ACTIVE,
 * token version current (logout-all / password change) and session not revoked. The role
 * comes from the DATABASE, not the token. Shared by HTTP and WebSocket authentication.
 */
export async function verifyAccessContext(token: string): Promise<AuthContext> {
  const claims = tokenService.verifyAccessToken(token);
  const state = await loadAuthState(claims.sub);
  if (!state) throw new UnauthorizedError('TOKEN_INVALID', 'Account not found');
  if (state.status === 'SUSPENDED') throw new AppError('USER_SUSPENDED', 'This account is suspended');
  if (state.status === 'CLOSED') throw new AppError('USER_CLOSED', 'This account is closed');
  if (state.tokenVersion !== claims.tv) throw new UnauthorizedError('SESSION_REVOKED', 'Session is no longer valid');
  if (!(await isSessionActive(claims.sid, claims.sub))) throw new UnauthorizedError('SESSION_REVOKED', 'Session has been revoked');
  return { userId: claims.sub, role: state.role, sessionId: claims.sid };
}

/** HTTP authentication middleware (Authorization: Bearer <jwt>). */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.get('authorization');
  if (!header || !/^Bearer\s+\S+$/i.test(header)) throw new UnauthorizedError('UNAUTHORIZED', 'Missing bearer token');
  const auth = await verifyAccessContext(header.replace(/^Bearer\s+/i, ''));
  req.auth = auth;
  setContextValues({ userId: auth.userId, role: auth.role });
  next();
};

/** Role-based access control. Must run after authenticate. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw new UnauthorizedError();
    if (!roles.includes(req.auth.role)) {
      logger.warn({ userId: req.auth.userId, role: req.auth.role, path: req.path }, 'RBAC: forbidden access attempt');
      throw new ForbiddenError();
    }
    next();
  };

export const requireAuthContext = (req: { auth?: AuthContext }) => {
  if (!req.auth) throw new UnauthorizedError();
  return req.auth;
};
