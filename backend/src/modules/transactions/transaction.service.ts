import { Types } from 'mongoose';
import { buildPagination, type Paginated } from '../../shared/http/pagination';
import { NotFoundError } from '../../shared/errors/app-error';
import { ledgerService, toLedgerEntryDto, type LedgerEntryDto } from '../ledger';
import { walletRepository } from '../wallets/wallet.repository';
import { TransactionModel, type TransactionStatus, type TransactionType } from './transaction.model';
import { transactionRepository, type TransactionFilters } from './transaction.repository';
import { toTransactionDto, type TransactionDto } from './transaction.dto';

export interface ListQuery {
  page: number;
  limit: number;
  sortBy: 'createdAt' | 'amount';
  sortOrder: 'asc' | 'desc';
  type?: TransactionType;
  status?: TransactionStatus;
  direction?: 'SENT' | 'RECEIVED';
  from?: Date;
  to?: Date;
  minAmount?: number;
  maxAmount?: number;
  search?: string;
}

export interface TransactionDetailDto extends TransactionDto {
  refundable: boolean;
  ledgerEntries: LedgerEntryDto[];
  ledger: { totalDebit: number; totalCredit: number; balanced: boolean };
}

const toFilters = (q: ListQuery, types?: TransactionType[]): TransactionFilters => ({
  types: q.type ? [q.type] : types,
  status: q.status,
  direction: q.direction,
  from: q.from,
  to: q.to,
  minAmount: q.minAmount,
  maxAmount: q.maxAmount,
  search: q.search,
});

const ownWallet = async (userId: string) => {
  const wallet = await walletRepository.findByUserId(userId);
  if (!wallet) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
  return wallet;
};

export const transactionService = {
  /** History for the caller's own wallet only — ownership comes from the authenticated user. */
  async listForUser(userId: string, q: ListQuery, types?: TransactionType[]): Promise<Paginated<TransactionDto>> {
    const wallet = await ownWallet(userId);
    const { items, total } = await transactionRepository.list(
      { ...toFilters(q, types), participantWalletId: wallet._id },
      q,
      { sortBy: q.sortBy, sortOrder: q.sortOrder },
    );
    const viewer = wallet._id.toString();
    return { items: items.map((t) => toTransactionDto(t, viewer)), pagination: buildPagination(q, total) };
  },

  /** Detail view; a non-participant gets 404 (existence is not revealed). */
  async getForUser(userId: string, transactionId: string, isRefundable: (t: Parameters<typeof toTransactionDto>[0]) => boolean): Promise<TransactionDetailDto> {
    const wallet = await ownWallet(userId);
    const tx = await transactionRepository.findByIdForWallet(transactionId, wallet._id);
    if (!tx) throw new NotFoundError('TRANSACTION_NOT_FOUND', 'Transaction not found');
    const entries = await ledgerService.findByTransaction(tx._id);
    const totalDebit = entries.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + e.amount, 0);
    const totalCredit = entries.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + e.amount, 0);
    return {
      ...toTransactionDto(tx, wallet._id.toString()),
      refundable: isRefundable(tx),
      // A user sees only the postings to their own wallet, plus proof the transaction balances.
      ledgerEntries: entries.filter((e) => e.walletId.equals(wallet._id)).map(toLedgerEntryDto),
      ledger: { totalDebit, totalCredit, balanced: entries.length >= 2 && totalDebit === totalCredit },
    };
  },

  async statusForUser(userId: string, transactionId: string) {
    const wallet = await ownWallet(userId);
    const tx = await transactionRepository.findByIdForWallet(transactionId, wallet._id);
    if (!tx) throw new NotFoundError('TRANSACTION_NOT_FOUND', 'Transaction not found');
    return {
      id: tx._id.toString(),
      reference: tx.reference,
      status: tx.status,
      failureCode: tx.failureCode ?? null,
      failureReason: tx.failureReason ?? null,
      completedAt: tx.completedAt ? new Date(tx.completedAt).toISOString() : null,
      updatedAt: new Date(tx.updatedAt).toISOString(),
    };
  },

  /** Recent distinct recipients of completed outgoing transfers (quick-transfer UI). */
  async recentRecipients(userId: string, limit = 5) {
    const wallet = await ownWallet(userId);
    const rows = await TransactionModel.aggregate<{ _id: Types.ObjectId; name: string; lastAt: Date; count: number }>([
      { $match: { fromWalletId: wallet._id, type: 'TRANSFER', status: 'COMPLETED' } },
      { $sort: { createdAt: -1 } },
      { $limit: 200 },
      { $group: { _id: '$toWalletId', name: { $first: '$toName' }, lastAt: { $first: '$createdAt' }, count: { $sum: 1 } } },
      { $sort: { lastAt: -1 } },
      { $limit: limit },
    ]);
    return rows.map((r) => ({ walletId: r._id.toString(), name: r.name, lastTransferAt: r.lastAt.toISOString(), transfers: r.count }));
  },
};
