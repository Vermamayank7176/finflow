import { Types, type ClientSession } from 'mongoose';
import { SYSTEM_SETTLEMENT_CODE, WalletModel, type WalletDoc, type WalletStatus } from './wallet.model';

type Id = string | Types.ObjectId;
const oid = (id: Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

export interface BalanceMutation {
  walletId: Id;
  amount: number;
  currency: string;
  session: ClientSession;
}

/**
 * All wallet persistence. Balance changes are ONLY possible through applyDebit/applyCredit,
 * which are conditional atomic updates — never read-modify-write.
 */
export const walletRepository = {
  async createUserWallet(userId: Id, currency: string, session: ClientSession): Promise<WalletDoc> {
    const [wallet] = await WalletModel.create(
      [{ userId: oid(userId), type: 'USER', currency, balance: 0, status: 'ACTIVE', version: 0, entrySequence: 0 }],
      { session },
    );
    return wallet!.toObject();
  },

  findById: (id: Id, session?: ClientSession) =>
    WalletModel.findById(oid(id)).session(session ?? null).lean<WalletDoc>().exec(),

  findByUserId: (userId: Id, session?: ClientSession) =>
    WalletModel.findOne({ userId: oid(userId), type: 'USER' }).session(session ?? null).lean<WalletDoc>().exec(),

  findSystemWallet: (currency: string, session?: ClientSession) =>
    WalletModel.findOne({ type: 'SYSTEM', systemCode: SYSTEM_SETTLEMENT_CODE, currency })
      .session(session ?? null)
      .lean<WalletDoc>()
      .exec(),

  /** Idempotent bootstrap of the simulated "outside world" settlement wallet per currency. */
  async ensureSystemWallet(currency: string): Promise<WalletDoc> {
    try {
      return (await WalletModel.findOneAndUpdate(
        { type: 'SYSTEM', systemCode: SYSTEM_SETTLEMENT_CODE, currency },
        {
          $setOnInsert: {
            type: 'SYSTEM',
            systemCode: SYSTEM_SETTLEMENT_CODE,
            currency,
            userId: null,
            balance: 0,
            status: 'ACTIVE',
            version: 0,
            entrySequence: 0,
          },
        },
        { upsert: true, returnDocument: 'after', lean: true },
      ))!;
    } catch (err) {
      // Two instances booting at once: the unique index makes one upsert lose; read the winner.
      if ((err as { code?: number }).code === 11000) return (await this.findSystemWallet(currency))!;
      throw err;
    }
  },

  /**
   * CONCURRENCY PRIMITIVE — conditional atomic debit.
   * The filter re-checks status, currency and (for user wallets) sufficient balance at the
   * moment of the write. Returns null if any condition fails; the caller then diagnoses why.
   */
  applyDebit: ({ walletId, amount, currency, session }: BalanceMutation, allowNegative = false) =>
    WalletModel.findOneAndUpdate(
      {
        _id: oid(walletId),
        status: 'ACTIVE',
        currency,
        ...(allowNegative ? {} : { balance: { $gte: amount } }),
      },
      { $inc: { balance: -amount, version: 1, entrySequence: 1 } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<WalletDoc | null>,

  /** Conditional atomic credit (wallet must be ACTIVE and in the same currency). */
  applyCredit: ({ walletId, amount, currency, session }: BalanceMutation) =>
    WalletModel.findOneAndUpdate(
      { _id: oid(walletId), status: 'ACTIVE', currency },
      { $inc: { balance: amount, version: 1, entrySequence: 1 } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<WalletDoc | null>,

  /** Optimistic-concurrency status change: succeeds only if version and current status match. */
  setStatus: (
    params: {
      walletId: Id;
      /** Strict OCC when provided; otherwise compare-and-set on the current status only. */
      expectedVersion?: number;
      from: WalletStatus;
      to: WalletStatus;
      reason: string | null;
      actorId: Id | null;
    },
    session: ClientSession,
  ) =>
    WalletModel.findOneAndUpdate(
      {
        _id: oid(params.walletId),
        status: params.from,
        type: 'USER',
        ...(params.expectedVersion !== undefined ? { version: params.expectedVersion } : {}),
      },
      {
        $set: {
          status: params.to,
          frozenReason: params.to === 'FROZEN' ? params.reason : null,
          frozenAt: params.to === 'FROZEN' ? new Date() : null,
          frozenBy: params.to === 'FROZEN' && params.actorId ? oid(params.actorId) : null,
        },
        $inc: { version: 1 },
      },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<WalletDoc | null>,

  /** Audited snapshot correction (reconciliation). Guarded by version — never a blind overwrite. */
  resyncBalance: (walletId: Id, expectedVersion: number, balance: number, session: ClientSession) =>
    WalletModel.findOneAndUpdate(
      { _id: oid(walletId), version: expectedVersion },
      { $set: { balance }, $inc: { version: 1 } },
      { session, returnDocument: 'after', lean: true },
    ).exec() as Promise<WalletDoc | null>,
};
