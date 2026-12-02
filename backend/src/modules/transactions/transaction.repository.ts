import { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { escapeRegex, toSkip } from '../../shared/http/pagination';
import { generateReference } from '../../shared/utils/ids';
import { isDuplicateKeyError } from '../../infrastructure/database/transaction';
import { sourcesFor } from './transaction.state';
import { TransactionModel, type TransactionDoc, type TransactionStatus, type TransactionType } from './transaction.model';

type Id = string | Types.ObjectId;
const oid = (id: Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

export interface TransactionFilters {
  participantWalletId?: Id;
  types?: TransactionType[];
  status?: TransactionStatus;
  direction?: 'SENT' | 'RECEIVED';
  from?: Date;
  to?: Date;
  minAmount?: number;
  maxAmount?: number;
  search?: string;
  userId?: Id;
  currency?: string;
}

export type NewTransaction = Omit<
  TransactionDoc,
  '_id' | 'reference' | 'status' | 'createdAt' | 'updatedAt' | 'completedAt' | 'failedAt' | 'refundTransactionId' | 'refundedAt' | 'failureCode' | 'failureReason'
>;

const buildQuery = (f: TransactionFilters): QueryFilter<TransactionDoc> => {
  const q: QueryFilter<TransactionDoc> = {};
  const and: QueryFilter<TransactionDoc>[] = [];
  if (f.participantWalletId) {
    const w = oid(f.participantWalletId);
    q.participantWalletIds = w;
    if (f.direction === 'SENT') q.fromWalletId = w;
    if (f.direction === 'RECEIVED') q.toWalletId = w;
  }
  if (f.userId) and.push({ $or: [{ fromUserId: oid(f.userId) }, { toUserId: oid(f.userId) }] });
  if (f.types?.length) q.type = { $in: f.types };
  if (f.status) q.status = f.status;
  if (f.currency) q.currency = f.currency;
  if (f.from || f.to) q.createdAt = { ...(f.from ? { $gte: f.from } : {}), ...(f.to ? { $lte: f.to } : {}) };
  if (f.minAmount !== undefined || f.maxAmount !== undefined) {
    q.amount = { ...(f.minAmount !== undefined ? { $gte: f.minAmount } : {}), ...(f.maxAmount !== undefined ? { $lte: f.maxAmount } : {}) };
  }
  if (f.search) {
    const term = f.search.trim();
    if (/^FF-/i.test(term)) {
      // Anchored prefix on an indexed field.
      q.reference = new RegExp(`^${escapeRegex(term.toUpperCase())}`);
    } else {
      const rx = new RegExp(escapeRegex(term), 'i');
      and.push({ $or: [{ description: rx }, { fromName: rx }, { toName: rx }, { reference: rx }] });
    }
  }
  if (and.length) q.$and = and;
  return q;
};

export const transactionRepository = {
  /** Inserts a PROCESSING transaction with a unique human reference (retry on the rare collision). */
  async createProcessing(data: NewTransaction): Promise<TransactionDoc> {
    for (let attempt = 0; ; attempt++) {
      try {
        const doc = await TransactionModel.create({ ...data, reference: generateReference(), status: 'PROCESSING' });
        return doc.toObject();
      } catch (err) {
        const keyPattern = (err as { keyPattern?: Record<string, unknown> }).keyPattern ?? {};
        if (isDuplicateKeyError(err) && 'reference' in keyPattern && attempt < 3) continue;
        throw err;
      }
    }
  },

  findById: (id: Id, session?: ClientSession) =>
    TransactionModel.findById(oid(id)).session(session ?? null).lean<TransactionDoc>().exec(),

  /** Ownership is part of the query: a non-participant gets null (→ 404, existence not leaked). */
  findByIdForWallet: (id: Id, walletId: Id) =>
    TransactionModel.findOne({ _id: oid(id), participantWalletIds: oid(walletId) }).lean<TransactionDoc>().exec(),

  findByInitiatorAndKey: (userId: Id, key: string) =>
    TransactionModel.findOne({ initiatedByUserId: oid(userId), idempotencyKey: key }).lean<TransactionDoc>().exec(),

  /** PROCESSING → COMPLETED (conditional). Null means another actor already finalised it. */
  markCompleted: (id: Id, session: ClientSession) =>
    TransactionModel.findOneAndUpdate(
      { _id: oid(id), status: { $in: sourcesFor('COMPLETED') } },
      { $set: { status: 'COMPLETED', completedAt: new Date() } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<TransactionDoc | null>,

  markFailed: (id: Id, failure: { code: string; reason: string }, session: ClientSession) =>
    TransactionModel.findOneAndUpdate(
      { _id: oid(id), status: { $in: sourcesFor('FAILED') } },
      { $set: { status: 'FAILED', failureCode: failure.code, failureReason: failure.reason, failedAt: new Date() } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<TransactionDoc | null>,

  markCancelled: (id: Id, reason: string, session: ClientSession) =>
    TransactionModel.findOneAndUpdate(
      { _id: oid(id), status: { $in: sourcesFor('CANCELLED') } },
      { $set: { status: 'CANCELLED', failureCode: 'TRANSACTION_CANCELLED', failureReason: reason, failedAt: new Date() } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<TransactionDoc | null>,

  /** Links a refund to its original exactly once (conditional on "not yet refunded"). */
  markRefunded: (originalId: Id, refundId: Id, session: ClientSession) =>
    TransactionModel.findOneAndUpdate(
      { _id: oid(originalId), type: 'TRANSFER', status: 'COMPLETED', refundTransactionId: null },
      { $set: { refundTransactionId: oid(refundId), refundedAt: new Date() } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<TransactionDoc | null>,

  async list(
    filters: TransactionFilters,
    page: { page: number; limit: number },
    sort: { sortBy: 'createdAt' | 'amount'; sortOrder: 'asc' | 'desc' } = { sortBy: 'createdAt', sortOrder: 'desc' },
  ) {
    const q = buildQuery(filters);
    const dir = sort.sortOrder === 'asc' ? 1 : -1;
    const [items, total] = await Promise.all([
      TransactionModel.find(q).sort({ [sort.sortBy]: dir, _id: dir }).skip(toSkip(page)).limit(page.limit).lean<TransactionDoc[]>(),
      TransactionModel.countDocuments(q),
    ]);
    return { items, total };
  },

  findStaleProcessing: (olderThan: Date, limit = 100) =>
    TransactionModel.find({ status: 'PROCESSING', createdAt: { $lt: olderThan } }).limit(limit).lean<TransactionDoc[]>().exec(),

  /** Counts used by risk rules (bounded time windows, indexed). */
  countForUser: (userId: Id, filter: { since: Date; status?: TransactionStatus; type?: TransactionType; toUserId?: Id }) =>
    TransactionModel.countDocuments({
      fromUserId: oid(userId),
      createdAt: { $gte: filter.since },
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.toUserId ? { toUserId: oid(filter.toUserId) } : {}),
    }).exec(),
};
