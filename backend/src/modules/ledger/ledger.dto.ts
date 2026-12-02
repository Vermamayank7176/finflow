import { formatMinor } from '../../shared/utils/money';
import type { LedgerEntryDoc } from './ledger.model';

export interface LedgerEntryDto {
  id: string;
  transactionId: string;
  transactionReference: string;
  transactionType: string;
  walletId: string;
  direction: LedgerEntryDoc['direction'];
  amount: number;
  amountFormatted: string;
  currency: string;
  balanceAfter: number;
  balanceAfterFormatted: string;
  sequence: number;
  description: string;
  createdAt: string;
}

export const toLedgerEntryDto = (e: LedgerEntryDoc): LedgerEntryDto => ({
  id: e._id.toString(),
  transactionId: e.transactionId.toString(),
  transactionReference: e.transactionReference,
  transactionType: e.transactionType,
  walletId: e.walletId.toString(),
  direction: e.direction,
  amount: e.amount,
  amountFormatted: formatMinor(e.amount, e.currency),
  currency: e.currency,
  balanceAfter: e.balanceAfter,
  balanceAfterFormatted: formatMinor(e.balanceAfter, e.currency),
  sequence: e.sequence,
  description: e.description,
  createdAt: new Date(e.createdAt).toISOString(),
});
