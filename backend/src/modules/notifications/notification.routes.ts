import { Router } from 'express';
import { z } from 'zod';
import { defineRoute } from '../../shared/http/define-route';
import { paginationQuery } from '../../shared/http/pagination';
import { sendPaginated, sendSuccess } from '../../shared/http/response';
import { objectIdParam, validated } from '../../shared/middleware/validate';
import { authenticate, requireAuthContext } from '../auth/auth.middleware';
import { notificationService } from './notification.service';

const listQuery = z.object({ page: paginationQuery.page, limit: paginationQuery.limit, status: z.enum(['all', 'unread', 'read']).default('all') });

export const buildNotificationRouter = (): Router => {
  const router = Router();
  const base = '/notifications';
  const tags = ['Notifications'];

  defineRoute(router, base, {
    method: 'get', path: '/', tags, auth: 'bearer', summary: 'My notifications (paginated, filter by read status)',
    middleware: [authenticate], query: listQuery,
    handler: async (req, res) => {
      const { items, pagination } = await notificationService.list(requireAuthContext(req).userId, validated(req, 'query'));
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    method: 'get', path: '/unread-count', tags, auth: 'bearer', summary: 'Unread notification count',
    middleware: [authenticate],
    handler: async (req, res) => sendSuccess(res, await notificationService.unreadCount(requireAuthContext(req).userId)),
  });
  defineRoute(router, base, {
    method: 'patch', path: '/read-all', tags, auth: 'bearer', summary: 'Mark all my notifications as read',
    middleware: [authenticate],
    handler: async (req, res) => sendSuccess(res, await notificationService.markAllRead(requireAuthContext(req).userId)),
  });
  defineRoute(router, base, {
    method: 'patch', path: '/:notificationId/read', tags, auth: 'bearer', summary: 'Mark one notification as read',
    errorCodes: ['NOTIFICATION_NOT_FOUND'],
    middleware: [authenticate], params: objectIdParam('notificationId'),
    handler: async (req, res) => {
      const { notificationId } = validated<{ notificationId: string }>(req, 'params');
      sendSuccess(res, await notificationService.markRead(requireAuthContext(req).userId, notificationId));
    },
  });
  return router;
};
