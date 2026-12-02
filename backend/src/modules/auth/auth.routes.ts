import { Router } from 'express';
import { defineRoute } from '../../shared/http/define-route';
import { requireCsrf } from '../../shared/middleware/csrf';
import { authLimiter } from '../../shared/middleware/rate-limit';
import { authController } from './auth.controller';
import { authenticate } from './auth.middleware';
import { loginBody, registerBody, sessionIdParams } from './auth.validators';

export const buildAuthRouter = (): Router => {
  const router = Router();
  const base = '/auth';
  const tags = ['Auth'];
  const limiter = authLimiter();

  defineRoute(router, base, {
    method: 'post', path: '/register', tags, auth: 'none', successStatus: 201,
    summary: 'Register a user (wallet is created automatically)',
    description: 'Creates the user, their wallet, USER_REGISTERED/WALLET_CREATED events and an audit record in one transaction. Sets the HttpOnly refresh cookie.',
    errorCodes: ['VALIDATION_ERROR', 'EMAIL_ALREADY_REGISTERED', 'RATE_LIMITED'],
    middleware: [limiter], body: registerBody, handler: authController.register!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/login', tags, auth: 'none',
    summary: 'Log in with email and password',
    errorCodes: ['INVALID_CREDENTIALS', 'ACCOUNT_LOCKED', 'USER_SUSPENDED', 'RATE_LIMITED'],
    middleware: [limiter], body: loginBody, handler: authController.login!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/refresh', tags, auth: 'refresh-cookie',
    summary: 'Rotate the refresh token and obtain a new access token',
    description: 'Requires the ff_rt cookie and the X-CSRF-Token header (double-submit of the ff_csrf cookie). Reuse of a rotated token revokes the session.',
    errorCodes: ['CSRF_TOKEN_INVALID', 'REFRESH_TOKEN_INVALID', 'REFRESH_TOKEN_REUSED', 'REFRESH_TOKEN_RACE', 'SESSION_REVOKED'],
    middleware: [limiter, requireCsrf], handler: authController.refresh!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/logout', tags, auth: 'refresh-cookie',
    summary: 'Log out this device (idempotent)', errorCodes: ['CSRF_TOKEN_INVALID'],
    middleware: [requireCsrf], handler: authController.logout!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/logout-all', tags, auth: 'bearer',
    summary: 'Log out from all devices (revokes every session and invalidates all access tokens)',
    middleware: [authenticate], handler: authController.logoutAll!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/me', tags, auth: 'bearer', summary: 'Current user and wallet',
    middleware: [authenticate], handler: authController.me!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/sessions', tags, auth: 'bearer', summary: 'List active sessions (devices)',
    middleware: [authenticate], handler: authController.listSessions!,
  });
  defineRoute(router, base, {
    method: 'delete', path: '/sessions/:sessionId', tags, auth: 'bearer', summary: 'Revoke one of my sessions',
    middleware: [authenticate], params: sessionIdParams, handler: authController.revokeSession!,
  });
  return router;
};
