import { formatMinor } from '../../shared/utils/money';
import type { TransactionDoc } from './transaction.model';

export interface TransactionPartyDto {
  walletId: string;
  name: string;
  userId?: string | null;
}

export interface TransactionDto {
  id: string;
  reference: string;
  type: TransactionDoc['type'];
  status: TransactionDoc['status'];
  simulated: boolean;
  amount: number;
  amountFormatted: string;
  currency: string;
  /** Relative to the viewing wallet: DEBIT = money left it, CREDIT = money arrived. */
  direction: 'DEBIT' | 'CREDIT' | null;
  counterparty: TransactionPartyDto | null;
  from: TransactionPartyDto;
  to: TransactionPartyDto;
  description: string;
  failureCode: string | null;
  failureReason: string | null;
  relatedTransactionId: string | null;
  refundTransactionId: string | null;
  refundedAt: string | null;
  createdAt: string;
  completedAt: string | null;
  failedAt: string | null;
}

const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);

/**
 * @param viewerWalletId the caller's wallet — determines direction/counterparty.
 * @param admin include internal user IDs (admin views only).
 */
export const toTransactionDto = (t: TransactionDoc, viewerWalletId?: string | null, admin = false): TransactionDto => {
  const from: TransactionPartyDto = { walletId: t.fromWalletId.toString(), name: t.fromName, ...(admin ? { userId: t.fromUserId?.toString() ?? null } : {}) };
  const to: TransactionPartyDto = { walletId: t.toWalletId.toString(), name: t.toName, ...(admin ? { userId: t.toUserId?.toString() ?? null } : {}) };
  const isSender = viewerWalletId ? from.walletId === viewerWalletId : false;
  const isRecipient = viewerWalletId ? to.walletId === viewerWalletId : false;
  return {
    id: t._id.toString(),
    reference: t.reference,
    type: t.type,
    status: t.status,
    simulated: t.simulated,
    amount: t.amount,
    amountFormatted: formatMinor(t.amount, t.currency),
    currency: t.currency,
    direction: isSender ? 'DEBIT' : isRecipient ? 'CREDIT' : null,
    counterparty: isSender ? to : isRecipient ? from : null,
    from,
    to,
    description: t.description ?? '',
    failureCode: t.failureCode ?? null,
    failureReason: t.failureReason ?? null,
    relatedTransactionId: t.relatedTransactionId?.toString() ?? null,
    refundTransactionId: t.refundTransactionId?.toString() ?? null,
    refundedAt: iso(t.refundedAt),
    createdAt: new Date(t.createdAt).toISOString(),
    completedAt: iso(t.completedAt),
    failedAt: iso(t.failedAt),
  };
};
