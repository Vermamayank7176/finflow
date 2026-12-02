import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { env } from '../../config/env';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { runInTransaction, isDuplicateKeyError } from '../../infrastructure/database/transaction';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { AppError, UnauthorizedError } from '../../shared/errors/app-error';
import { addMinutes, addDays } from '../../shared/utils/time';
import { sha256Hex } from '../../shared/utils/crypto';
import { auditService } from '../audit';
import { buildEvent } from '../events/event-types';
import { enqueueEvents, notifyOutbox } from '../outbox/outbox.writer';
import { userRepository } from '../users/user.repository';
import { toUserDto, type UserDto } from '../users/user.dto';
import type { UserDoc } from '../users/user.model';
import { walletRepository } from '../wallets/wallet.repository';
import { toWalletDto, type WalletDto } from '../wallets/wallet.dto';
import { sessionRepository } from './session.repository';
import { disconnectUser } from '../../infrastructure/socket/socket-server';
import { tokenService } from './token.service';
import type { Role } from './auth.types';

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface AuthResult {
  user: UserDto;
  accessToken: string;
  accessTokenExpiresIn: number;
  /** Raw refresh token — set as an HttpOnly cookie by the controller, never returned in JSON. */
  refreshToken: string;
  sessionId: string;
}

/** Equalises response time for unknown emails so login timing does not reveal registrations. */
const DUMMY_HASH = bcrypt.hashSync('finflow-timing-equaliser', 10);

const invalidateAuthCaches = async (userId: string, sessionIds: string[] = []) =>
  cache.del(CacheKeys.authState(userId), CacheKeys.userProfile(userId), ...sessionIds.map(CacheKeys.sessionActive));

async function issueSession(user: UserDoc, meta: ClientMeta): Promise<AuthResult> {
  const sessionId = new Types.ObjectId();
  const { secret, hash } = tokenService.createRefreshSecret();
  await sessionRepository.create({
    _id: sessionId,
    userId: user._id,
    refreshTokenHash: hash,
    expiresAt: addDays(new Date(), env.REFRESH_TOKEN_TTL_DAYS),
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return {
    user: toUserDto(user),
    accessToken: tokenService.signAccessToken({
      sub: user._id.toString(),
      role: user.role as Role,
      sid: sessionId.toString(),
      tv: user.tokenVersion,
    }),
    accessTokenExpiresIn: env.JWT_ACCESS_TTL_SECONDS,
    refreshToken: tokenService.composeRefreshToken(sessionId.toString(), secret),
    sessionId: sessionId.toString(),
  };
}

const assertUserActive = (user: UserDoc) => {
  if (user.status === 'SUSPENDED') throw new AppError('USER_SUSPENDED', 'This account is suspended. Contact support.');
  if (user.status === 'CLOSED') throw new AppError('USER_CLOSED', 'This account is closed.');
};

export const authService = {
  /**
   * Registration = user + wallet + events + audit in ONE transaction: a user can never
   * exist without a wallet, and USER_REGISTERED/WALLET_CREATED are emitted iff it commits.
   */
  async register(
    input: { fullName: string; email: string; password: string; currency?: string },
    meta: ClientMeta,
  ): Promise<AuthResult & { wallet: WalletDto }> {
    const email = input.email.trim().toLowerCase();
    const currency = input.currency ?? env.DEFAULT_CURRENCY;
    if (await userRepository.existsByEmail(email)) {
      throw new AppError('EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
    }
    // Hash outside the transaction: bcrypt is deliberately slow and must not hold DB resources.
    const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS);

    let created: { user: UserDoc; wallet: Awaited<ReturnType<typeof walletRepository.createUserWallet>> };
    try {
      created = await runInTransaction(
        async (session) => {
          const user = await userRepository.create({ fullName: input.fullName.trim(), email, passwordHash }, session);
          const wallet = await walletRepository.createUserWallet(user._id, currency, session);
          const userId = user._id.toString();
          await enqueueEvents(
            [
              buildEvent('USER_REGISTERED', { type: 'user', id: userId }, { userId, fullName: user.fullName, email }),
              buildEvent('WALLET_CREATED', { type: 'wallet', id: wallet._id.toString() }, { walletId: wallet._id.toString(), userId, currency }),
            ],
            session,
          );
          await auditService.record(
            { action: 'USER_REGISTERED', targetType: 'user', targetId: userId, actorId: userId, actorRole: 'USER', metadata: { walletId: wallet._id.toString(), currency } },
            session,
          );
          return { user, wallet };
        },
        { label: 'auth.register' },
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new AppError('EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
      throw err;
    }
    notifyOutbox();
    metrics.authEventsTotal.inc({ event: 'register' });
    const auth = await issueSession(created.user, meta);
    return { ...auth, wallet: toWalletDto(created.wallet) };
  },

  async login(input: { email: string; password: string }, meta: ClientMeta): Promise<AuthResult> {
    const user = await userRepository.findByEmail(input.email, { withPassword: true });
    const auditFailure = (reason: string, userId?: string) =>
      auditService.recordSafe({
        action: 'LOGIN_FAILED',
        targetType: 'user',
        targetId: userId ?? null,
        actorId: userId ?? null,
        actorRole: userId ? 'USER' : 'ANONYMOUS',
        outcome: 'FAILURE',
        metadata: { reason, emailHash: sha256Hex(input.email.trim().toLowerCase()).slice(0, 16) },
      });

    if (!user) {
      await bcrypt.compare(input.password, DUMMY_HASH);
      metrics.authEventsTotal.inc({ event: 'login_failed' });
      await auditFailure('UNKNOWN_EMAIL');
      throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password');
    }
    const userId = user._id.toString();

    if (user.lockUntil && user.lockUntil > new Date()) {
      await auditFailure('ACCOUNT_LOCKED', userId);
      throw new AppError('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', {
        lockedUntil: user.lockUntil.toISOString(),
      });
    }

    const valid = await bcrypt.compare(input.password, user.passwordHash);
    if (!valid) {
      metrics.authEventsTotal.inc({ event: 'login_failed' });
      const updated = await userRepository.incrementFailedLogins(user._id);
      await auditFailure('BAD_PASSWORD', userId);
      if (updated && updated.failedLoginAttempts >= env.LOGIN_MAX_FAILED_ATTEMPTS) {
        const until = addMinutes(new Date(), env.LOGIN_LOCKOUT_MINUTES);
        await userRepository.lockAccount(user._id, until);
        metrics.authEventsTotal.inc({ event: 'account_locked' });
        await runInTransaction(
          async (session) => {
            await auditService.record(
              { action: 'ACCOUNT_LOCKED', targetType: 'user', targetId: userId, actorId: null, actorRole: 'SYSTEM', metadata: { until } },
              session,
            );
            await enqueueEvents(
              [buildEvent('SECURITY_ALERT', { type: 'user', id: userId }, { userId, alert: 'ACCOUNT_LOCKED', ip: meta.ip, userAgent: meta.userAgent })],
              session,
            );
          },
          { label: 'auth.lockout' },
        );
        notifyOutbox();
      }
      throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password');
    }

    // Status is checked only AFTER the password, so status cannot be probed without credentials.
    if (user.status !== 'ACTIVE') {
      await auditFailure(`STATUS_${user.status}`, userId);
      assertUserActive(user);
    }

    await userRepository.recordSuccessfulLogin(user._id);
    const result = await issueSession(user, meta);
    metrics.authEventsTotal.inc({ event: 'login' });
    await auditService.recordSafe({
      action: 'LOGIN_SUCCESS',
      targetType: 'session',
      targetId: result.sessionId,
      actorId: userId,
      actorRole: user.role,
    });
    return result;
  },

  /**
   * Refresh-token rotation with reuse detection.
   *  - presented token == current  → rotate atomically, issue new pair
   *  - presented token == previous, within grace window → benign concurrent refresh (409, client retries)
   *  - anything else for a live session → token theft suspected: revoke the session, alert the user
   */
  async refresh(rawToken: string | undefined, meta: ClientMeta): Promise<AuthResult> {
    const { sessionId, hash } = tokenService.parseRefreshToken(rawToken);
    const { secret: newSecret, hash: newHash } = tokenService.createRefreshSecret();
    const rotated = await sessionRepository.rotate(sessionId, hash, newHash, meta);

    if (!rotated) {
      const existing = await sessionRepository.findById(sessionId);
      if (!existing || existing.expiresAt <= new Date()) {
        throw new UnauthorizedError('REFRESH_TOKEN_INVALID', 'Session not found or expired. Please sign in again.');
      }
      if (existing.revokedAt) throw new UnauthorizedError('SESSION_REVOKED', 'Session has been revoked. Please sign in again.');
      const graceMs = env.REFRESH_REUSE_GRACE_SECONDS * 1000;
      if (
        existing.previousRefreshTokenHash === hash &&
        existing.rotatedAt &&
        Date.now() - new Date(existing.rotatedAt).getTime() <= graceMs
      ) {
        throw new AppError('REFRESH_TOKEN_RACE', 'Token was just rotated by a concurrent request; retry.');
      }
      const userId = existing.userId.toString();
      await sessionRepository.revoke(sessionId, 'TOKEN_REUSE');
      await invalidateAuthCaches(userId, [sessionId]);
      metrics.authEventsTotal.inc({ event: 'refresh_reuse_detected' });
      logger.warn({ sessionId, userId }, 'Refresh token reuse detected — session revoked');
      await runInTransaction(
        async (session) => {
          await auditService.record(
            {
              action: 'TOKEN_REFRESHED_REUSE_DETECTED',
              targetType: 'session',
              targetId: sessionId,
              actorId: userId,
              actorRole: 'USER',
              outcome: 'FAILURE',
              metadata: { ip: meta.ip },
            },
            session,
          );
          await enqueueEvents(
            [buildEvent('SECURITY_ALERT', { type: 'user', id: userId }, { userId, alert: 'REFRESH_TOKEN_REUSE', ip: meta.ip, userAgent: meta.userAgent })],
            session,
          );
        },
        { label: 'auth.reuse' },
      );
      notifyOutbox();
      throw new UnauthorizedError('REFRESH_TOKEN_REUSED', 'Refresh token reuse detected. Session revoked; please sign in again.');
    }

    const user = await userRepository.findById(rotated.userId);
    if (!user || user.status !== 'ACTIVE') {
      await sessionRepository.revoke(sessionId, 'USER_SUSPENDED');
      if (!user) throw new UnauthorizedError('REFRESH_TOKEN_INVALID', 'Account no longer exists');
      assertUserActive(user);
    }
    metrics.authEventsTotal.inc({ event: 'refresh' });
    return {
      user: toUserDto(user!),
      accessToken: tokenService.signAccessToken({ sub: user!._id.toString(), role: user!.role, sid: sessionId, tv: user!.tokenVersion }),
      accessTokenExpiresIn: env.JWT_ACCESS_TTL_SECONDS,
      refreshToken: tokenService.composeRefreshToken(sessionId, newSecret),
      sessionId,
    };
  },

  /** Logout is idempotent: an absent or invalid cookie still results in cleared cookies. */
  async logout(rawToken: string | undefined): Promise<void> {
    let parsed: ReturnType<typeof tokenService.parseRefreshToken>;
    try {
      parsed = tokenService.parseRefreshToken(rawToken);
    } catch {
      return;
    }
    const session = await sessionRepository.findById(parsed.sessionId);
    if (!session || session.revokedAt) return;
    // Only the holder of the current (or just-rotated) secret may end the session.
    if (session.refreshTokenHash !== parsed.hash && session.previousRefreshTokenHash !== parsed.hash) return;
    await sessionRepository.revoke(parsed.sessionId, 'LOGOUT');
    const userId = session.userId.toString();
    await invalidateAuthCaches(userId, [parsed.sessionId]);
    metrics.authEventsTotal.inc({ event: 'logout' });
    await auditService.recordSafe({ action: 'LOGOUT', targetType: 'session', targetId: parsed.sessionId, actorId: userId, actorRole: 'USER' });
  },

  /** Revokes every session and bumps tokenVersion, killing all outstanding access tokens at once. */
  async logoutAll(userId: string): Promise<{ revokedSessions: number }> {
    const revoked = await runInTransaction(
      async (session) => {
        const count = await sessionRepository.revokeAllForUser(userId, 'LOGOUT_ALL', { session });
        await userRepository.bumpTokenVersion(userId, session);
        await auditService.record({ action: 'LOGOUT_ALL', targetType: 'user', targetId: userId, metadata: { revokedSessions: count } }, session);
        await enqueueEvents([buildEvent('SECURITY_ALERT', { type: 'user', id: userId }, { userId, alert: 'LOGOUT_ALL' })], session);
        return count;
      },
      { label: 'auth.logoutAll' },
    );
    notifyOutbox();
    await invalidateAuthCaches(userId);
    disconnectUser(userId);
    metrics.authEventsTotal.inc({ event: 'logout_all' });
    return { revokedSessions: revoked };
  },

  async listSessions(userId: string, currentSessionId: string) {
    const sessions = await sessionRepository.listActiveForUser(userId);
    return sessions.map((s) => ({
      id: s._id.toString(),
      current: s._id.toString() === currentSessionId,
      ip: s.ip ?? null,
      userAgent: s.userAgent ?? null,
      createdAt: new Date(s.createdAt).toISOString(),
      lastUsedAt: new Date(s.lastUsedAt).toISOString(),
      expiresAt: new Date(s.expiresAt).toISOString(),
    }));
  },

  /** Ownership enforced in the query itself: a user can only revoke their own sessions. */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const revoked = await sessionRepository.revoke(sessionId, 'REVOKED_BY_USER', { userId });
    if (!revoked) throw new AppError('NOT_FOUND', 'Session not found');
    await cache.del(CacheKeys.sessionActive(sessionId));
    await auditService.recordSafe({ action: 'SESSION_REVOKED', targetType: 'session', targetId: sessionId });
  },

  /**
   * Password change: verify current password, store new hash, bump tokenVersion, revoke all
   * OTHER sessions, alert the user. The current device receives a fresh access token.
   */
  async changePassword(
    auth: { userId: string; sessionId: string },
    input: { currentPassword: string; newPassword: string },
  ): Promise<{ accessToken: string; accessTokenExpiresIn: number }> {
    const user = await userRepository.findById(auth.userId, { withPassword: true });
    if (!user) throw new UnauthorizedError();
    if (!(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
      await auditService.recordSafe({ action: 'PASSWORD_CHANGED', targetType: 'user', targetId: auth.userId, outcome: 'FAILURE', metadata: { reason: 'BAD_CURRENT_PASSWORD' } });
      throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect');
    }
    if (await bcrypt.compare(input.newPassword, user.passwordHash)) {
      throw new AppError('PASSWORD_REUSE', 'New password must be different from the current password');
    }
    const passwordHash = await bcrypt.hash(input.newPassword, env.BCRYPT_ROUNDS);
    const updated = await runInTransaction(
      async (session) => {
        const u = await userRepository.updatePassword(auth.userId, passwordHash, session);
        const revoked = await sessionRepository.revokeAllForUser(auth.userId, 'PASSWORD_CHANGED', {
          exceptSessionId: auth.sessionId,
          session,
        });
        await auditService.record(
          { action: 'PASSWORD_CHANGED', targetType: 'user', targetId: auth.userId, metadata: { otherSessionsRevoked: revoked } },
          session,
        );
        await enqueueEvents(
          [buildEvent('SECURITY_ALERT', { type: 'user', id: auth.userId }, { userId: auth.userId, alert: 'PASSWORD_CHANGED' })],
          session,
        );
        return u!;
      },
      { label: 'auth.changePassword' },
    );
    notifyOutbox();
    await invalidateAuthCaches(auth.userId);
    return {
      accessToken: tokenService.signAccessToken({ sub: auth.userId, role: updated.role, sid: auth.sessionId, tv: updated.tokenVersion }),
      accessTokenExpiresIn: env.JWT_ACCESS_TTL_SECONDS,
    };
  },

  async me(userId: string): Promise<{ user: UserDto; wallet: WalletDto | null }> {
    const [user, wallet] = await Promise.all([userRepository.findById(userId), walletRepository.findByUserId(userId)]);
    if (!user) throw new UnauthorizedError();
    return { user: toUserDto(user), wallet: wallet ? toWalletDto(wallet) : null };
  },

  invalidateAuthCaches,
};
