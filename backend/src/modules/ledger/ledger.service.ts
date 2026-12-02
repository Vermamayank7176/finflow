import type { ClientSession, Types } from 'mongoose';
import { AppError } from '../../shared/errors/app-error';
import { sumMinor } from '../../shared/utils/money';
import type { WalletDoc } from '../wallets/wallet.model';
import { ledgerRepository, type LedgerFilters } from './ledger.repository';
import type { LedgerDirection, LedgerEntryDoc } from './ledger.model';

export interface PostingTransaction {
  _id: Types.ObjectId;
  reference: string;
  type: string;
  amount: number;
  currency: string;
  description?: string | null;
}

export interface Posting {
  direction: LedgerDirection;
  /** The wallet document AFTER its atomic balance update (balance & entrySequence are final). */
  walletAfter: WalletDoc;
  amount: number;
}

/**
 * Validates and appends a balanced set of postings for one transaction.
 * Invariants checked BEFORE anything is written (the caller's transaction aborts otherwise):
 *  - at least one debit and one credit
 *  - Σ debits == Σ credits == transaction amount
 *  - every posting in the transaction currency, positive integer amount
 *  - each wallet's posting sequence equals its post-update entrySequence (no gaps)
 */
export const ledgerService = {
  async postDoubleEntry(tx: PostingTransaction, postings: Posting[], session: ClientSession): Promise<LedgerEntryDoc[]> {
    const debits = postings.filter((p) => p.direction === 'DEBIT');
    const credits = postings.filter((p) => p.direction === 'CREDIT');
    if (debits.length === 0 || credits.length === 0) {
      throw new AppError('TRANSACTION_FAILED', 'Ledger posting requires at least one debit and one credit');
    }
    const totalDebit = sumMinor(debits.map((p) => p.amount));
    const totalCredit = sumMinor(credits.map((p) => p.amount));
    if (totalDebit !== totalCredit || totalDebit !== tx.amount) {
      throw new AppError('TRANSACTION_FAILED', 'Unbalanced ledger posting rejected', { totalDebit, totalCredit, amount: tx.amount });
    }
    for (const p of postings) {
      if (!Number.isSafeInteger(p.amount) || p.amount <= 0) throw new AppError('TRANSACTION_FAILED', 'Invalid posting amount');
      if (p.walletAfter.currency !== tx.currency) throw new AppError('TRANSACTION_FAILED', 'Posting currency mismatch');
    }

    const docs = await ledgerRepository.append(
      postings.map((p) => ({
        transactionId: tx._id,
        transactionReference: tx.reference,
        transactionType: tx.type,
        walletId: p.walletAfter._id,
        direction: p.direction,
        amount: p.amount,
        currency: tx.currency,
        balanceAfter: p.walletAfter.balance,
        sequence: p.walletAfter.entrySequence,
        description: tx.description ?? '',
      })),
      session,
    );
    return docs.map((d) => d.toObject() as LedgerEntryDoc);
  },

  list: (filters: LedgerFilters, page: { page: number; limit: number }, sortOrder: 'asc' | 'desc' = 'desc') =>
    ledgerRepository.list(filters, page, sortOrder),

  findByTransaction: ledgerRepository.findByTransaction,
  walletTotals: ledgerRepository.walletTotals,

  /** Verifies one transaction's postings are balanced. */
  async verifyTransaction(transactionId: string) {
    const entries = await ledgerRepository.findByTransaction(transactionId);
    const debit = sumMinor(entries.filter((e) => e.direction === 'DEBIT').map((e) => e.amount));
    const credit = sumMinor(entries.filter((e) => e.direction === 'CREDIT').map((e) => e.amount));
    return { entries: entries.length, totalDebit: debit, totalCredit: credit, balanced: entries.length >= 2 && debit === credit };
  },
};
