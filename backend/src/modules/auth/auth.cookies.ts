import type { Response } from 'express';
import { env } from '../../config/env';
import { clearCsrfToken, issueCsrfToken } from '../../shared/middleware/csrf';

export const REFRESH_COOKIE = 'ff_rt';
/** The refresh cookie is only ever sent to the auth endpoints that need it. */
const REFRESH_PATH = '/api/v1/auth';

export const setAuthCookies = (res: Response, refreshToken: string): string => {
  res.cookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'strict',
    path: REFRESH_PATH,
    domain: env.COOKIE_DOMAIN,
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  });
  return issueCsrfToken(res);
};

export const clearAuthCookies = (res: Response) => {
  res.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH, domain: env.COOKIE_DOMAIN, httpOnly: true, sameSite: 'strict', secure: env.COOKIE_SECURE });
  clearCsrfToken(res);
};
