import { Router } from 'express';
import { defineRoute } from '../../shared/http/define-route';
import { sendSuccess } from '../../shared/http/response';
import { authenticate, requireAuthContext } from '../auth/auth.middleware';
import { analyticsService } from './analytics.service';

export const buildAnalyticsRouter = (): Router => {
  const router = Router();
  defineRoute(router, '/analytics', {
    method: 'get', path: '/dashboard', tags: ['Analytics'], auth: 'bearer',
    summary: 'My dashboard: live balance + cached incoming/outgoing totals, 30-day activity, recent transactions',
    middleware: [authenticate],
    handler: async (req, res) => sendSuccess(res, await analyticsService.userDashboard(requireAuthContext(req).userId)),
  });
  return router;
};
