import { Router } from 'express';
import { buildAuthRouter } from './modules/auth';
import { buildUserRouter } from './modules/users';
import { buildWalletRouter } from './modules/wallets';
import { buildTransferRouter } from './modules/transfers';
import { buildNotificationRouter } from './modules/notifications';
import { buildAnalyticsRouter } from './modules/analytics';
import { buildAdminRouter } from './modules/admin';
import { env } from './config/env';
import { sendSuccess } from './shared/http/response';

/** Versioned API router (/api/v1). Each module contributes its own router under its base path. */
export const buildApiRouter = (): Router => {
  const router = Router();
  // Index so that opening the bare prefix in a browser explains the API instead of returning 404.
  router.get('/', (_req, res) =>
    sendSuccess(res, {
      name: 'FinFlow API',
      version: 'v1',
      note: 'All money is simulated.',
      links: {
        ...(env.SWAGGER_ENABLED ? { docs: '/api/docs', openapi: '/api/docs/openapi.json' } : {}),
        health: '/health',
        login: 'POST /api/v1/auth/login',
      },
    }),
  );
  router.use('/auth', buildAuthRouter());
  router.use('/users', buildUserRouter());
  router.use('/wallet', buildWalletRouter());
  router.use('/transfers', buildTransferRouter());
  router.use('/notifications', buildNotificationRouter());
  router.use('/analytics', buildAnalyticsRouter());
  router.use('/admin', buildAdminRouter());
  return router;
};
