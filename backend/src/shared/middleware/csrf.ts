import type { RequestHandler, Response } from 'express';
import { env } from '../../config/env';
import { AppError } from '../errors/app-error';
import { randomToken, timingSafeEqualStr } from '../utils/crypto';

export const CSRF_COOKIE = 'ff_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/** Issues a double-submit CSRF token: readable cookie that the SPA echoes in a header. */
export const issueCsrfToken = (res: Response): string => {
  const token = randomToken(24);
  res.cookie(CSRF_COOKIE, token, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: 'strict',
    path: '/',
    domain: env.COOKIE_DOMAIN,
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  });
  return token;
};

export const clearCsrfToken = (res: Response) =>
  res.clearCookie(CSRF_COOKIE, { path: '/', domain: env.COOKIE_DOMAIN, sameSite: 'strict', secure: env.COOKIE_SECURE });

/**
 * Required on endpoints authenticated by cookie (refresh / logout). Endpoints using the
 * Authorization header are not CSRF-able (browsers never attach that header cross-site).
 */
export const requireCsrf: RequestHandler = (req, _res, next) => {
  const cookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
  const header = req.get(CSRF_HEADER);
  if (!cookie || !header || !timingSafeEqualStr(cookie, header)) {
    throw new AppError('CSRF_TOKEN_INVALID', 'Missing or invalid CSRF token');
  }
  next();
};
