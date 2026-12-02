import { Router } from 'express';
import { defineRoute } from '../../shared/http/define-route';
import { transferLimiter } from '../../shared/middleware/rate-limit';
import { authenticate } from '../auth/auth.middleware';
import { requireIdempotencyKey } from '../idempotency';
import { transferController } from '../transfers/transfer.controller';
import { ledgerListQuery, simulationBody, transactionListQuery } from '../transfers/transfer.validators';
import { walletController } from './wallet.controller';

export const buildWalletRouter = (): Router => {
  const router = Router();
  const base = '/wallet';
  const tags = ['Wallet'];
  const limiter = transferLimiter();

  defineRoute(router, base, { method: 'get', path: '/', tags, auth: 'bearer', summary: 'My wallet', middleware: [authenticate], handler: walletController.get! });
  defineRoute(router, base, {
    method: 'get', path: '/balance', tags, auth: 'bearer', summary: 'My balance (always read from the database, never cached)',
    middleware: [authenticate], handler: walletController.balance!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/summary', tags, auth: 'bearer', summary: 'Wallet summary with ledger proof, daily usage and limits',
    middleware: [authenticate], handler: walletController.summary!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/ledger', tags, auth: 'bearer', summary: 'My immutable ledger entries',
    middleware: [authenticate], query: ledgerListQuery, handler: walletController.ledger!,
  });
  defineRoute(router, base, {
    method: 'get', path: '/transactions', tags, auth: 'bearer', summary: 'All my wallet transactions (paginated, filterable, searchable)',
    middleware: [authenticate], query: transactionListQuery, handler: walletController.transactions!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/deposit-simulation', tags, auth: 'bearer', idempotencyKey: true, successStatus: 201,
    summary: 'SIMULATED deposit into my wallet (demo environments only)',
    errorCodes: ['SIMULATION_NOT_ALLOWED', 'INVALID_AMOUNT', 'INVALID_CURRENCY', 'CURRENCY_MISMATCH', 'WALLET_FROZEN', 'IDEMPOTENCY_KEY_REQUIRED'],
    middleware: [authenticate, limiter, requireIdempotencyKey], body: simulationBody, handler: transferController.deposit!,
  });
  defineRoute(router, base, {
    method: 'post', path: '/withdrawal-simulation', tags, auth: 'bearer', idempotencyKey: true, successStatus: 201,
    summary: 'SIMULATED withdrawal from my wallet',
    errorCodes: ['INSUFFICIENT_BALANCE', 'INVALID_AMOUNT', 'INVALID_CURRENCY', 'WALLET_FROZEN', 'TRANSFER_LIMIT_EXCEEDED', 'IDEMPOTENCY_KEY_REQUIRED'],
    middleware: [authenticate, limiter, requireIdempotencyKey], body: simulationBody, handler: transferController.withdraw!,
  });
  return router;
};
