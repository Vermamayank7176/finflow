import { Router } from 'express';
import type { z } from 'zod';
import { defineRoute } from '../../shared/http/define-route';
import { sendPaginated, sendSuccess } from '../../shared/http/response';
import { validated } from '../../shared/middleware/validate';
import { transferLimiter } from '../../shared/middleware/rate-limit';
import { authenticate, requireAuthContext, requireRole } from '../auth/auth.middleware';
import { adminAnalyticsService } from '../analytics/admin-analytics.service';
import { requireIdempotencyKey } from '../idempotency';
import { outboxService } from '../outbox/outbox.service';
import { reconciliationService } from '../reconciliation/reconciliation.service';
import { riskService } from '../risk/risk.service';
import { sendMovement } from '../transfers/transfer.controller';
import { transferService } from '../transfers/transfer.service';
import { simulationBody } from '../transfers/transfer.validators';
import { walletService } from '../wallets/wallet.service';
import { adminService } from './admin.service';
import * as v from './admin.validators';

type Any = Record<string, never> & Record<string, unknown>;
const q = <T = Any>(req: Parameters<typeof validated>[0]) => validated<T>(req, 'query');
const p = <T = Any>(req: Parameters<typeof validated>[0]) => validated<T>(req, 'params');
const b = <T = Any>(req: Parameters<typeof validated>[0]) => validated<T>(req, 'body');
const actor = (req: Parameters<typeof requireAuthContext>[0]) => requireAuthContext(req).userId;
const pageOf = (x: { page: number; limit: number }) => ({ page: x.page, limit: x.limit });

/** Every admin route: authenticated + ADMIN role (enforced on the server, not just in the UI). */
export const buildAdminRouter = (): Router => {
  const router = Router();
  router.use(authenticate, requireRole('ADMIN', 'SUPER_ADMIN'));
  const base = '/admin';
  const doc = { auth: 'bearer' as const, roles: ['ADMIN', 'SUPER_ADMIN'], errorCodes: ['FORBIDDEN'] };
  /** Sensitive actions (role management, global limits, financial corrections): SUPER_ADMIN only. */
  const superOnly = { auth: 'bearer' as const, roles: ['SUPER_ADMIN'], errorCodes: ['FORBIDDEN'], middleware: [requireRole('SUPER_ADMIN')] };

  // ---- overview & analytics ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/dashboard', tags: ['Admin'], summary: 'Platform overview (cached 30 s)',
    handler: async (_req, res) => sendSuccess(res, await adminAnalyticsService.dashboard()),
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/analytics', tags: ['Admin'], summary: 'Daily series: volume, success vs failed, user growth, risk flags',
    query: v.analyticsQuery, handler: async (req, res) => sendSuccess(res, await adminAnalyticsService.analytics(q<{ days: number }>(req).days)),
  });

  // ---- users ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/users', tags: ['Admin · Users'], summary: 'Search and filter users',
    query: v.listUsersQuery,
    handler: async (req, res) => {
      const x = q<{ page: number; limit: number; sortBy: 'createdAt'; sortOrder: 'asc' | 'desc'; search?: string; status?: 'ACTIVE'; role?: 'USER' }>(req);
      const { items, pagination } = await adminService.listUsers({ search: x.search, status: x.status, role: x.role }, pageOf(x), { sortBy: x.sortBy, sortOrder: x.sortOrder });
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/users/:userId', tags: ['Admin · Users'], summary: 'User detail: wallet, limits, sessions, risk flags, recent activity',
    params: v.userIdParams, handler: async (req, res) => sendSuccess(res, await adminService.getUser(p<{ userId: string }>(req).userId)),
  });
  defineRoute(router, base, {
    ...doc, method: 'patch', path: '/users/:userId/status', tags: ['Admin · Users'], summary: 'Suspend / reactivate / close a user (revokes sessions)',
    errorCodes: ['FORBIDDEN', 'USER_NOT_FOUND', 'OPERATION_NOT_ALLOWED', 'CONCURRENT_MODIFICATION'],
    params: v.userIdParams, body: v.userStatusBody,
    handler: async (req, res) => {
      const { status, reason } = b<{ status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED'; reason: string }>(req);
      sendSuccess(res, await adminService.setUserStatus(p<{ userId: string }>(req).userId, status, reason, actor(req), requireAuthContext(req).role));
    },
  });
  defineRoute(router, base, {
    ...superOnly, method: 'patch', path: '/users/:userId/role', tags: ['Admin · Users'],
    summary: 'SUPER ADMIN: promote a user to ADMIN or demote an admin to USER',
    errorCodes: ['FORBIDDEN', 'USER_NOT_FOUND', 'OPERATION_NOT_ALLOWED', 'CONCURRENT_MODIFICATION'],
    params: v.userIdParams, body: v.userRoleBody,
    handler: async (req, res) => {
      const { role, reason } = b<{ role: 'USER' | 'ADMIN'; reason: string }>(req);
      sendSuccess(res, await adminService.setUserRole(p<{ userId: string }>(req).userId, role, reason, actor(req)));
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'patch', path: '/users/:userId/limits', tags: ['Admin · Users'], summary: 'Set or clear per-user transfer limits',
    params: v.userIdParams, body: v.userLimitsBody,
    handler: async (req, res) => sendSuccess(res, await adminService.setUserLimits(p<{ userId: string }>(req).userId, b<{ limits: null }>(req).limits, actor(req))),
  });

  // ---- wallets ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/wallets', tags: ['Admin · Wallets'], summary: 'List user wallets with owners',
    query: v.listWalletsQuery,
    handler: async (req, res) => {
      const x = q<{ page: number; limit: number; status?: 'ACTIVE'; currency?: string; search?: string }>(req);
      const { items, pagination } = await adminService.listWallets(x, pageOf(x));
      sendPaginated(res, items, pagination);
    },
  });
  for (const freeze of [true, false]) {
    defineRoute(router, base, {
      ...doc, method: 'patch', path: `/wallets/:walletId/${freeze ? 'freeze' : 'unfreeze'}`, tags: ['Admin · Wallets'],
      summary: freeze ? 'Freeze a wallet (blocks sending and receiving)' : 'Unfreeze a wallet',
      errorCodes: ['FORBIDDEN', 'WALLET_NOT_FOUND', freeze ? 'WALLET_ALREADY_FROZEN' : 'WALLET_NOT_FROZEN', 'CONCURRENT_MODIFICATION'],
      params: v.walletIdParams, body: v.freezeBody,
      handler: async (req, res) => {
        const { reason, expectedVersion } = b<{ reason: string; expectedVersion?: number }>(req);
        sendSuccess(res, await walletService.setFrozen(p<{ walletId: string }>(req).walletId, freeze, reason, actor(req), expectedVersion));
      },
    });
  }
  defineRoute(router, base, {
    ...doc, method: 'post', path: '/wallets/:walletId/deposit-simulation', tags: ['Admin · Wallets'], idempotencyKey: true, successStatus: 201,
    summary: 'SIMULATED deposit into any user wallet (authorised administrative workflow)',
    middleware: [transferLimiter(), requireIdempotencyKey], params: v.walletIdParams, body: simulationBody,
    handler: async (req, res) =>
      sendMovement(res, await transferService.deposit({ userId: actor(req), role: 'ADMIN' }, b(req), req.idempotencyKey!, p<{ walletId: string }>(req).walletId)),
  });

  // ---- transactions & ledger & audit ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/transactions', tags: ['Admin · Transactions'], summary: 'System-wide transactions (filter, search, sort, paginate)',
    query: v.listTransactionsQuery,
    handler: async (req, res) => {
      const x = q<{ page: number; limit: number; sortBy: 'createdAt' | 'amount'; sortOrder: 'asc' | 'desc' } & Record<string, unknown>>(req);
      const { items, pagination } = await adminService.listTransactions(x as never, pageOf(x), { sortBy: x.sortBy, sortOrder: x.sortOrder });
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/transactions/:transactionId', tags: ['Admin · Transactions'], summary: 'Transaction investigation view (ledger, related, risk, audit)',
    params: v.transactionIdParams, handler: async (req, res) => sendSuccess(res, await adminService.getTransaction(p<{ transactionId: string }>(req).transactionId)),
  });
  defineRoute(router, base, {
    method: 'post', path: '/transactions/:transactionId/refund-simulation', tags: ['Admin · Transactions'], ...doc, idempotencyKey: true, successStatus: 201,
    summary: 'SIMULATED refund of a transfer, initiated by an administrator',
    middleware: [transferLimiter(), requireIdempotencyKey], params: v.transactionIdParams, body: v.resyncBody.partial(),
    handler: async (req, res) =>
      sendMovement(res, await transferService.refund({ userId: actor(req), role: 'ADMIN' }, p<{ transactionId: string }>(req).transactionId, { reason: b<{ reason?: string }>(req).reason }, req.idempotencyKey!)),
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/ledger', tags: ['Admin · Ledger'], summary: 'Ledger viewer (immutable postings)',
    query: v.ledgerQuery,
    handler: async (req, res) => {
      const x = q<{ page: number; limit: number; sortOrder: 'asc' | 'desc'; walletId?: string; transactionId?: string; direction?: 'DEBIT'; type?: string; from?: Date; to?: Date }>(req);
      const { items, pagination } = await adminService.listLedger(
        { walletId: x.walletId, transactionId: x.transactionId, direction: x.direction, transactionType: x.type, from: x.from, to: x.to },
        pageOf(x),
        x.sortOrder,
      );
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/audit-logs', tags: ['Admin · Audit'], summary: 'Immutable audit trail',
    query: v.auditQuery,
    handler: async (req, res) => {
      const x = q<z.infer<typeof v.auditQuery>>(req);
      const { items, pagination } = await adminService.listAuditLogs(x, pageOf(x));
      sendPaginated(res, items, pagination);
    },
  });

  // ---- risk ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/suspicious-activity', tags: ['Admin · Risk'], summary: 'Risk flags (simulated heuristics)',
    query: v.riskQuery,
    handler: async (req, res) => {
      const x = q<z.infer<typeof v.riskQuery>>(req);
      const { items, pagination } = await riskService.list(x, pageOf(x));
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'patch', path: '/suspicious-activity/:flagId', tags: ['Admin · Risk'], summary: 'Review / resolve / dismiss a risk flag',
    errorCodes: ['FORBIDDEN', 'RISK_FLAG_NOT_FOUND', 'INVALID_STATE_TRANSITION'],
    params: v.flagIdParams, body: v.riskReviewBody,
    handler: async (req, res) => sendSuccess(res, await riskService.review(p<{ flagId: string }>(req).flagId, b(req), actor(req))),
  });

  // ---- settings ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/settings/transfer-limits', tags: ['Admin · Settings'], summary: 'Current global transfer limits (minor units)',
    handler: async (_req, res) => sendSuccess(res, await adminService.getTransferLimits()),
  });
  defineRoute(router, base, {
    ...superOnly, method: 'put', path: '/settings/transfer-limits', tags: ['Admin · Settings'], summary: 'SUPER ADMIN: update global transfer limits (optimistic concurrency via expectedVersion)',
    errorCodes: ['FORBIDDEN', 'CONCURRENT_MODIFICATION'], body: v.transferLimitsBody,
    handler: async (req, res) => {
      const { limits, expectedVersion } = b<{ limits: never; expectedVersion: number }>(req);
      sendSuccess(res, await adminService.updateTransferLimits(limits, expectedVersion, actor(req)));
    },
  });

  // ---- reconciliation ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/reconciliation', tags: ['Admin · Reconciliation'], summary: 'Reconciliation reports',
    query: v.reconciliationListQuery,
    handler: async (req, res) => {
      const x = q<{ page: number; limit: number; scope?: 'FULL' }>(req);
      const { items, pagination } = await reconciliationService.list(pageOf(x), { scope: x.scope });
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'post', path: '/reconciliation/run', tags: ['Admin · Reconciliation'], successStatus: 201,
    summary: 'Run a full reconciliation now (snapshot-consistent; never modifies financial data)',
    handler: async (req, res) => sendSuccess(res, await reconciliationService.runFull('MANUAL', actor(req)), 201),
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/reconciliation/reports/:reportId', tags: ['Admin · Reconciliation'], summary: 'One report with discrepancies',
    params: v.reportIdParams, handler: async (req, res) => sendSuccess(res, await reconciliationService.get(p<{ reportId: string }>(req).reportId)),
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/reconciliation/:walletId', tags: ['Admin · Reconciliation'], summary: 'Reconcile a single wallet now',
    params: v.walletIdParams, handler: async (req, res) => sendSuccess(res, await reconciliationService.reconcileWallet(p<{ walletId: string }>(req).walletId, actor(req))),
  });
  defineRoute(router, base, {
    ...superOnly, method: 'post', path: '/reconciliation/:walletId/resync-snapshot', tags: ['Admin · Reconciliation'],
    summary: 'SUPER ADMIN: controlled correction — re-derive a wallet snapshot from its (authoritative) ledger. Audited.',
    errorCodes: ['FORBIDDEN', 'WALLET_NOT_FOUND', 'RECONCILIATION_REQUIRED', 'OPERATION_NOT_ALLOWED', 'CONCURRENT_MODIFICATION'],
    params: v.walletIdParams, body: v.resyncBody,
    handler: async (req, res) => sendSuccess(res, await reconciliationService.resyncSnapshot(p<{ walletId: string }>(req).walletId, b<{ reason: string }>(req).reason, actor(req))),
  });

  // ---- operations ----
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/outbox', tags: ['Admin · Operations'], summary: 'Outbox events (backlog, failures)',
    query: v.outboxQuery,
    handler: async (req, res) => {
      const x = q<{ page: number; limit: number; status?: 'FAILED'; eventType?: string }>(req);
      const { items, pagination } = await outboxService.list(x, pageOf(x));
      sendPaginated(res, items, pagination);
    },
  });
  defineRoute(router, base, {
    ...doc, method: 'post', path: '/outbox/:eventId/requeue', tags: ['Admin · Operations'], summary: 'Requeue a dead (FAILED) outbox event',
    errorCodes: ['FORBIDDEN', 'OUTBOX_EVENT_NOT_FOUND', 'OPERATION_NOT_ALLOWED'],
    params: v.eventIdParams, handler: async (req, res) => sendSuccess(res, await outboxService.requeue(p<{ eventId: string }>(req).eventId, actor(req))),
  });
  defineRoute(router, base, {
    ...doc, method: 'get', path: '/system/health', tags: ['Admin · Operations'], summary: 'Dependencies, outbox backlog, consumer lag, jobs, process stats',
    handler: async (_req, res) => sendSuccess(res, await adminService.systemHealth()),
  });
  return router;
};
