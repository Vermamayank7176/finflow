import { Router } from 'express';
import { defineRoute } from '../../shared/http/define-route';
import { clientIp, createLimiter } from '../../shared/middleware/rate-limit';
import { authController, authenticate, changePasswordBody } from '../auth';
import { userController } from './user.controller';
import { recipientLookupQuery, updateProfileBody } from './user.validators';

export const buildUserRouter = (): Router => {
  const router = Router();
  const base = '/users';
  const tags = ['Users'];
  const lookupLimiter = createLimiter({
    name: 'recipient-lookup',
    windowMs: 60_000,
    limit: 60,
    keyGenerator: (req) => (req.auth ? `user:${req.auth.userId}` : clientIp(req)),
    message: 'Too many recipient lookups.',
  });

  defineRoute(router, base, {
    method: 'get', path: '/profile', tags, auth: 'bearer', summary: 'Get my profile (cached)',
    middleware: [authenticate], handler: userController.getProfile!,
  });
  defineRoute(router, base, {
    method: 'patch', path: '/profile', tags, auth: 'bearer', summary: 'Update my profile',
    middleware: [authenticate], body: updateProfileBody, handler: userController.updateProfile!,
  });
  defineRoute(router, base, {
    method: 'patch', path: '/change-password', tags, auth: 'bearer',
    summary: 'Change password (revokes other sessions, returns a new access token)',
    errorCodes: ['INVALID_CREDENTIALS', 'PASSWORD_REUSE', 'VALIDATION_ERROR'],
    middleware: [authenticate], body: changePasswordBody, handler: authController.changePassword!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/recipients/lookup', tags, auth: 'bearer',
    summary: 'Find an active recipient by email (masked response)',
    errorCodes: ['RECIPIENT_NOT_FOUND', 'SELF_TRANSFER_NOT_ALLOWED'],
    middleware: [authenticate, lookupLimiter], query: recipientLookupQuery, handler: userController.lookupRecipient!,
  });
  return router;
};
