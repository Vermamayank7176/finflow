import type { RequestHandler } from 'express';
import { sendSuccess } from '../../shared/http/response';
import { validated } from '../../shared/middleware/validate';
import { requireAuthContext } from '../auth/auth.middleware';
import { userService } from './user.service';

export const userController: Record<string, RequestHandler> = {
  async getProfile(req, res) {
    sendSuccess(res, await userService.getProfile(requireAuthContext(req).userId));
  },
  async updateProfile(req, res) {
    sendSuccess(res, await userService.updateProfile(requireAuthContext(req).userId, validated(req, 'body')));
  },
  async lookupRecipient(req, res) {
    const { email } = validated<{ email: string }>(req, 'query');
    sendSuccess(res, await userService.lookupRecipient(requireAuthContext(req).userId, email));
  },
};
