import { Router } from 'express';
import { defineRoute } from '../../shared/http/define-route';
import { transferLimiter } from '../../shared/middleware/rate-limit';
import { authenticate } from '../auth/auth.middleware';
import { requireIdempotencyKey } from '../idempotency';
import { transferController } from './transfer.controller';
import { refundBody, transactionIdParams, transactionListQuery, transferBody } from './transfer.validators';

const MONEY_ERRORS = [
  'INVALID_AMOUNT',
  'INVALID_CURRENCY',
  'CURRENCY_MISMATCH',
  'INSUFFICIENT_BALANCE',
  'WALLET_FROZEN',
  'TRANSFER_LIMIT_EXCEEDED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_CONFLICT',
  'DUPLICATE_REQUEST',
  'RATE_LIMITED',
  'TRANSACTION_FAILED',
];

export const buildTransferRouter = (): Router => {
  const router = Router();
  const base = '/transfers';
  const tags = ['Transfers'];
  const limiter = transferLimiter();

  defineRoute(router, base, {
    method: 'post', path: '/', tags, auth: 'bearer', idempotencyKey: true, successStatus: 201,
    summary: 'Send money to another user (atomic, idempotent)',
    description: 'Amount is an integer in minor units. Retrying with the same Idempotency-Key returns the original result (Idempotent-Replayed: true).',
    errorCodes: [...MONEY_ERRORS, 'RECIPIENT_NOT_FOUND', 'RECIPIENT_UNAVAILABLE', 'SELF_TRANSFER_NOT_ALLOWED'],
    middleware: [authenticate, limiter, requireIdempotencyKey], body: transferBody, handler: transferController.create!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/', tags, auth: 'bearer', summary: 'My transfers and refunds (paginated, filterable)',
    middleware: [authenticate], query: transactionListQuery, handler: transferController.list!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/recipients/recent', tags, auth: 'bearer', summary: 'Recent recipients for quick transfer',
    middleware: [authenticate], handler: transferController.recentRecipients!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/:transactionId', tags, auth: 'bearer', summary: 'Transaction detail (participants only)',
    errorCodes: ['TRANSACTION_NOT_FOUND'],
    middleware: [authenticate], params: transactionIdParams, handler: transferController.get!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/:transactionId/status', tags, auth: 'bearer', summary: 'Transaction status',
    errorCodes: ['TRANSACTION_NOT_FOUND'],
    middleware: [authenticate], params: transactionIdParams, handler: transferController.status!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/:transactionId/refund-simulation', tags, auth: 'bearer', idempotencyKey: true, successStatus: 201,
    summary: 'SIMULATED refund of a completed transfer (recipient or admin)',
    description: 'Creates a new compensating REFUND_SIMULATION transaction. The original transaction and its ledger entries are preserved.',
    errorCodes: [...MONEY_ERRORS, 'TRANSACTION_NOT_FOUND', 'REFUND_NOT_ALLOWED', 'ALREADY_REFUNDED'],
    middleware: [authenticate, limiter, requireIdempotencyKey], params: transactionIdParams, body: refundBody, handler: transferController.refund!,
  });
  return router;
};
