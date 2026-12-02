import { z } from 'zod';
import { env } from '../../config/env';
import { minorAmountSchema } from '../../shared/utils/money';
import { paginationQuery } from '../../shared/http/pagination';
import { emailSchema } from '../auth/auth.validators';
import { TRANSACTION_STATUSES, TRANSACTION_TYPES } from '../transactions/transaction.model';

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a valid id');

export const currencySchema = z
  .string({ error: 'currency is required' })
  .trim()
  .toUpperCase()
  .refine((c) => env.SUPPORTED_CURRENCIES.includes(c), { message: 'Unsupported currency' });

const description = z.string().trim().max(140, 'description must be at most 140 characters').default('');

export const transferBody = z
  .object({
    recipientEmail: emailSchema.optional(),
    recipientWalletId: objectId.optional(),
    amount: minorAmountSchema,
    currency: currencySchema,
    description,
  })
  .refine((b) => Boolean(b.recipientEmail) !== Boolean(b.recipientWalletId), {
    message: 'Provide exactly one of recipientEmail or recipientWalletId',
    path: ['recipientEmail'],
  });

export const simulationBody = z.object({ amount: minorAmountSchema, currency: currencySchema, description });

export const refundBody = z.object({ reason: z.string().trim().max(100).optional() });

export const transactionIdParams = z.object({ transactionId: objectId });

const dateParam = z.coerce.date({ error: 'must be an ISO date' });
const amountParam = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const transactionListQuery = z.object({
  ...paginationQuery,
  sortBy: z.enum(['createdAt', 'amount']).default('createdAt'),
  type: z.enum(TRANSACTION_TYPES).optional(),
  status: z.enum(TRANSACTION_STATUSES).optional(),
  direction: z.enum(['SENT', 'RECEIVED']).optional(),
  from: dateParam.optional(),
  to: dateParam.optional(),
  minAmount: amountParam.optional(),
  maxAmount: amountParam.optional(),
  search: z.string().trim().min(1).max(64).optional(),
});

export const ledgerListQuery = z.object({
  ...paginationQuery,
  direction: z.enum(['DEBIT', 'CREDIT']).optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  from: dateParam.optional(),
  to: dateParam.optional(),
});

export type TransferBody = z.infer<typeof transferBody>;
export type SimulationBody = z.infer<typeof simulationBody>;
