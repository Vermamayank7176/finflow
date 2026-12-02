import { z } from 'zod';
import { paginationQuery } from '../../shared/http/pagination';
import { AUDIT_ACTIONS } from '../audit/audit.model';
import { OUTBOX_STATUSES } from '../outbox/outbox.model';
import { RISK_FLAG_STATUSES, RISK_RULES, RISK_SEVERITIES } from '../risk/risk-flag.model';
import { transferLimitsSchema } from '../risk/limits.service';
import { TRANSACTION_STATUSES, TRANSACTION_TYPES } from '../transactions/transaction.model';
import { currencySchema } from '../transfers/transfer.validators';
import { ROLES, USER_STATUSES } from '../users/user.model';
import { WALLET_STATUSES } from '../wallets/wallet.model';

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a valid id');
const page = { page: paginationQuery.page, limit: paginationQuery.limit };
const date = z.coerce.date({ error: 'must be an ISO date' });
const reason = z.string().trim().min(3, 'reason must be at least 3 characters').max(200);
const minor = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const userIdParams = z.object({ userId: objectId });
export const walletIdParams = z.object({ walletId: objectId });
export const transactionIdParams = z.object({ transactionId: objectId });
export const flagIdParams = z.object({ flagId: objectId });
export const reportIdParams = z.object({ reportId: objectId });
export const eventIdParams = z.object({ eventId: z.string().uuid('must be a UUID') });

export const listUsersQuery = z.object({
  ...page,
  sortOrder: paginationQuery.sortOrder,
  sortBy: z.enum(['createdAt', 'fullName', 'email', 'lastLoginAt']).default('createdAt'),
  search: z.string().trim().min(1).max(100).optional(),
  status: z.enum(USER_STATUSES).optional(),
  role: z.enum(ROLES).optional(),
});

export const userStatusBody = z.object({ status: z.enum(USER_STATUSES), reason });

/** SUPER_ADMIN can only be bootstrapped by the seed — never granted through the API. */
export const userRoleBody = z.object({ role: z.enum(['USER', 'ADMIN']), reason });

export const userLimitsBody = z.object({
  limits: z
    .object({
      maxTransferAmount: minor.nullable().optional(),
      dailyAmountLimit: minor.nullable().optional(),
      dailyCountLimit: z.number().int().positive().max(10_000).nullable().optional(),
    })
    .nullable(),
});

export const listWalletsQuery = z.object({
  ...page,
  status: z.enum(WALLET_STATUSES).optional(),
  currency: currencySchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export const freezeBody = z.object({ reason, expectedVersion: z.number().int().min(0).optional() });

export const listTransactionsQuery = z.object({
  ...page,
  sortOrder: paginationQuery.sortOrder,
  sortBy: z.enum(['createdAt', 'amount']).default('createdAt'),
  type: z.enum(TRANSACTION_TYPES).optional(),
  status: z.enum(TRANSACTION_STATUSES).optional(),
  userId: objectId.optional(),
  walletId: objectId.optional(),
  currency: currencySchema.optional(),
  from: date.optional(),
  to: date.optional(),
  minAmount: z.coerce.number().int().min(0).optional(),
  maxAmount: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().min(1).max(64).optional(),
});

export const ledgerQuery = z.object({
  ...page,
  sortOrder: paginationQuery.sortOrder,
  walletId: objectId.optional(),
  transactionId: objectId.optional(),
  direction: z.enum(['DEBIT', 'CREDIT']).optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  from: date.optional(),
  to: date.optional(),
});

export const auditQuery = z.object({
  ...page,
  actorId: objectId.optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  targetType: z.string().trim().max(50).optional(),
  targetId: z.string().trim().max(100).optional(),
  outcome: z.enum(['SUCCESS', 'FAILURE']).optional(),
  from: date.optional(),
  to: date.optional(),
});

export const riskQuery = z.object({
  ...page,
  status: z.enum(RISK_FLAG_STATUSES).optional(),
  severity: z.enum(RISK_SEVERITIES).optional(),
  rule: z.enum(RISK_RULES).optional(),
  userId: objectId.optional(),
});

export const riskReviewBody = z.object({
  status: z.enum(['UNDER_REVIEW', 'RESOLVED', 'DISMISSED']),
  note: z.string().trim().max(500).optional(),
});

export const transferLimitsBody = z.object({ limits: transferLimitsSchema, expectedVersion: z.number().int().min(0) });

export const reconciliationListQuery = z.object({ ...page, scope: z.enum(['FULL', 'WALLET']).optional() });
export const resyncBody = z.object({ reason });

export const outboxQuery = z.object({ ...page, status: z.enum(OUTBOX_STATUSES).optional(), eventType: z.string().max(60).optional() });

export const analyticsQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });
