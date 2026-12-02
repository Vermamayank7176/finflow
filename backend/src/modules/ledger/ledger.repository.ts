import { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { toSkip } from '../../shared/http/pagination';
import { LedgerEntryModel, type LedgerDirection, type LedgerEntryDoc } from './ledger.model';

type Id = string | Types.ObjectId;
const oid = (id: Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

export interface LedgerFilters {
  walletId?: Id;
  transactionId?: Id;
  direction?: LedgerDirection;
  transactionType?: string;
  from?: Date;
  to?: Date;
}

const buildQuery = (f: LedgerFilters): QueryFilter<LedgerEntryDoc> => {
  const q: QueryFilter<LedgerEntryDoc> = {};
  if (f.walletId) q.walletId = oid(f.walletId);
  if (f.transactionId) q.transactionId = oid(f.transactionId);
  if (f.direction) q.direction = f.direction;
  if (f.transactionType) q.transactionType = f.transactionType;
  if (f.from || f.to) q.createdAt = { ...(f.from ? { $gte: f.from } : {}), ...(f.to ? { $lte: f.to } : {}) };
  return q;
};

export const ledgerRepository = {
  /** The ONLY write path: append postings inside the caller's transaction. */
  append: (entries: Omit<LedgerEntryDoc, '_id' | 'createdAt'>[], session: ClientSession) =>
    LedgerEntryModel.insertMany(entries, { session, ordered: true }),

  findByTransaction: (transactionId: Id, session?: ClientSession) =>
    LedgerEntryModel.find({ transactionId: oid(transactionId) }).sort({ direction: -1 }).session(session ?? null).lean<LedgerEntryDoc[]>().exec(),

  async list(filters: LedgerFilters, page: { page: number; limit: number }, sortOrder: 'asc' | 'desc' = 'desc') {
    const q = buildQuery(filters);
    // Per-wallet queries sort by sequence (index {walletId, sequence}); global ones by time.
    const sort: Record<string, 1 | -1> = filters.walletId
      ? { sequence: sortOrder === 'asc' ? 1 : -1 }
      : { createdAt: sortOrder === 'asc' ? 1 : -1, _id: sortOrder === 'asc' ? 1 : -1 };
    const [items, total] = await Promise.all([
      LedgerEntryModel.find(q).sort(sort).skip(toSkip(page)).limit(page.limit).lean<LedgerEntryDoc[]>(),
      LedgerEntryModel.countDocuments(q),
    ]);
    return { items, total };
  },

  /** Ledger-derived balance: Σ credits − Σ debits. This is the authoritative balance. */
  async walletTotals(walletId: Id, session?: ClientSession) {
    const [row] = await LedgerEntryModel.aggregate<{ credits: number; debits: number; entries: number; maxSequence: number }>([
      { $match: { walletId: oid(walletId) } },
      {
        $group: {
          _id: null,
          credits: { $sum: { $cond: [{ $eq: ['$direction', 'CREDIT'] }, '$amount', 0] } },
          debits: { $sum: { $cond: [{ $eq: ['$direction', 'DEBIT'] }, '$amount', 0] } },
          entries: { $sum: 1 },
          maxSequence: { $max: '$sequence' },
        },
      },
    ]).session(session ?? null);
    const credits = row?.credits ?? 0;
    const debits = row?.debits ?? 0;
    return { credits, debits, balance: credits - debits, entries: row?.entries ?? 0, maxSequence: row?.maxSequence ?? 0 };
  },

  latestForWallet: (walletId: Id, session?: ClientSession) =>
    LedgerEntryModel.findOne({ walletId: oid(walletId) }).sort({ sequence: -1 }).session(session ?? null).lean<LedgerEntryDoc>().exec(),
};
