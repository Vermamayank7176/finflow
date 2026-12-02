import type { Request, RequestHandler, Response } from 'express';
import { sendSuccess, sendCreated } from '../../shared/http/response';
import { isAppError } from '../../shared/errors/app-error';
import { validated } from '../../shared/middleware/validate';
import { authService, type AuthResult, type ClientMeta } from './auth.service';
import { clearAuthCookies, REFRESH_COOKIE, setAuthCookies } from './auth.cookies';
import { requireAuthContext } from './auth.middleware';
import type { ChangePasswordBody, LoginBody, RegisterBody } from './auth.validators';

const meta = (req: Request): ClientMeta => ({ ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 256) });

/** The refresh token goes ONLY into the HttpOnly cookie; the JSON carries the short-lived access token. */
const respondWithSession = (res: Response, result: AuthResult, status: number, extra: Record<string, unknown> = {}) => {
  const csrfToken = setAuthCookies(res, result.refreshToken);
  return sendSuccess(
    res,
    { user: result.user, accessToken: result.accessToken, expiresIn: result.accessTokenExpiresIn, csrfToken, ...extra },
    status,
  );
};

const TERMINAL_REFRESH_ERRORS = new Set(['REFRESH_TOKEN_INVALID', 'REFRESH_TOKEN_REUSED', 'SESSION_REVOKED', 'USER_SUSPENDED', 'USER_CLOSED']);

export const authController: Record<string, RequestHandler> = {
  async register(req, res) {
    const body = validated<RegisterBody>(req, 'body');
    const result = await authService.register(body, meta(req));
    respondWithSession(res, result, 201, { wallet: result.wallet });
  },

  async login(req, res) {
    const result = await authService.login(validated<LoginBody>(req, 'body'), meta(req));
    respondWithSession(res, result, 200);
  },

  async refresh(req, res) {
    try {
      const result = await authService.refresh(req.cookies?.[REFRESH_COOKIE], meta(req));
      respondWithSession(res, result, 200);
    } catch (err) {
      if (isAppError(err) && TERMINAL_REFRESH_ERRORS.has(err.code)) clearAuthCookies(res);
      throw err;
    }
  },

  async logout(req, res) {
    await authService.logout(req.cookies?.[REFRESH_COOKIE]);
    clearAuthCookies(res);
    sendSuccess(res, { loggedOut: true });
  },

  async logoutAll(req, res) {
    const auth = requireAuthContext(req);
    const result = await authService.logoutAll(auth.userId);
    clearAuthCookies(res);
    sendSuccess(res, result);
  },

  async me(req, res) {
    sendSuccess(res, await authService.me(requireAuthContext(req).userId));
  },

  async listSessions(req, res) {
    const auth = requireAuthContext(req);
    sendSuccess(res, await authService.listSessions(auth.userId, auth.sessionId));
  },

  async revokeSession(req, res) {
    const auth = requireAuthContext(req);
    await authService.revokeSession(auth.userId, validated<{ sessionId: string }>(req, 'params').sessionId);
    sendSuccess(res, { revoked: true });
  },

  async changePassword(req, res) {
    const auth = requireAuthContext(req);
    const result = await authService.changePassword(auth, validated<ChangePasswordBody>(req, 'body'));
    sendSuccess(res, { ...result, message: 'Password changed. Other sessions have been signed out.' });
  },
};

export { sendCreated };
