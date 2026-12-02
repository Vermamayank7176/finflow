import type { RequestHandler } from 'express';
import { sendPaginated, sendSuccess } from '../../shared/http/response';
import { validated } from '../../shared/middleware/validate';
import { requireAuthContext } from '../auth/auth.middleware';
import { transactionService, type ListQuery } from '../transactions';
import { walletService, type LedgerQuery } from './wallet.service';

export const walletController: Record<string, RequestHandler> = {
  async get(req, res) {
    sendSuccess(res, await walletService.getWallet(requireAuthContext(req).userId));
  },
  async balance(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    sendSuccess(res, await walletService.getBalance(requireAuthContext(req).userId));
  },
  async summary(req, res) {
    sendSuccess(res, await walletService.getSummary(requireAuthContext(req).userId));
  },
  async ledger(req, res) {
    const { items, pagination } = await walletService.listLedger(requireAuthContext(req).userId, validated<LedgerQuery>(req, 'query'));
    sendPaginated(res, items, pagination);
  },
  async transactions(req, res) {
    const { items, pagination } = await transactionService.listForUser(requireAuthContext(req).userId, validated<ListQuery>(req, 'query'));
    sendPaginated(res, items, pagination);
  },
};
