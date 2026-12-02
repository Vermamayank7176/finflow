import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { WalletModel } from '../../src/modules/wallets/wallet.model';
import { LedgerEntryModel } from '../../src/modules/ledger/ledger.model';
import { TransactionModel } from '../../src/modules/transactions/transaction.model';
import type { TestContext } from './test-app';
import { bearer, type TestUser } from './factories';

export const key = () => `k-${randomUUID()}`;

export async function deposit(ctx: TestContext, user: TestUser, amount: number, currency = 'INR') {
  const res = await ctx.http
    .post('/api/v1/wallet/deposit-simulation')
    .set(bearer(user.accessToken))
    .set('Idempotency-Key', key())
    .send({ amount, currency });
  if (res.status !== 201) throw new Error(`deposit failed ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

export const transfer = (
  ctx: TestContext,
  from: TestUser,
  body: Record<string, unknown>,
  idempotencyKey: string = key(),
) => ctx.http.post('/api/v1/transfers').set(bearer(from.accessToken)).set('Idempotency-Key', idempotencyKey).send({ currency: 'INR', ...body });

export const balanceOf = async (walletId: string) => (await WalletModel.findById(walletId).lean())!.balance;

/**
 * Independent invariant checker (raw aggregations — deliberately NOT the reconciliation
 * service under test):
 *  1. Σ debits == Σ credits globally, and Σ of all wallet balances == 0
 *  2. every wallet's snapshot == Σ credits − Σ debits of its postings
 *  3. every wallet's postings have contiguous sequences 1..entrySequence and the last
 *     balanceAfter equals the snapshot
 *  4. every COMPLETED transaction has exactly one DEBIT and one CREDIT of its amount;
 *     non-completed transactions have none
 *  5. no user wallet is negative
 */
export async function assertLedgerInvariants(): Promise<void> {
  const [global] = await LedgerEntryModel.aggregate([
    { $group: { _id: null, d: { $sum: { $cond: [{ $eq: ['$direction', 'DEBIT'] }, '$amount', 0] } }, c: { $sum: { $cond: [{ $eq: ['$direction', 'CREDIT'] }, '$amount', 0] } } } },
  ]);
  expect(global?.d ?? 0).toBe(global?.c ?? 0);
  const [walletSum] = await WalletModel.aggregate([{ $group: { _id: null, total: { $sum: '$balance' } } }]);
  expect(walletSum?.total ?? 0).toBe(0);

  const wallets = await WalletModel.find().lean();
  for (const w of wallets) {
    if (w.type === 'USER') expect(w.balance).toBeGreaterThanOrEqual(0);
    const entries = await LedgerEntryModel.find({ walletId: w._id }).sort({ sequence: 1 }).lean();
    const ledgerBalance = entries.reduce((s, e) => s + (e.direction === 'CREDIT' ? e.amount : -e.amount), 0);
    expect({ wallet: w._id.toString(), balance: w.balance }).toEqual({ wallet: w._id.toString(), balance: ledgerBalance });
    expect(entries.map((e) => e.sequence)).toEqual(entries.map((_, i) => i + 1));
    expect(entries.length).toBe(w.entrySequence);
    if (entries.length) expect(entries[entries.length - 1]!.balanceAfter).toBe(w.balance);
  }

  const perTx = await LedgerEntryModel.aggregate<{ _id: mongoose.Types.ObjectId; debits: number; credits: number; dAmt: number; cAmt: number }>([
    {
      $group: {
        _id: '$transactionId',
        debits: { $sum: { $cond: [{ $eq: ['$direction', 'DEBIT'] }, 1, 0] } },
        credits: { $sum: { $cond: [{ $eq: ['$direction', 'CREDIT'] }, 1, 0] } },
        dAmt: { $sum: { $cond: [{ $eq: ['$direction', 'DEBIT'] }, '$amount', 0] } },
        cAmt: { $sum: { $cond: [{ $eq: ['$direction', 'CREDIT'] }, '$amount', 0] } },
      },
    },
  ]);
  const byTx = new Map(perTx.map((r) => [r._id.toString(), r]));
  const txs = await TransactionModel.find().lean();
  for (const t of txs) {
    const r = byTx.get(t._id.toString());
    if (t.status === 'COMPLETED') {
      expect({ ref: t.reference, debits: r?.debits, credits: r?.credits, dAmt: r?.dAmt, cAmt: r?.cAmt }).toEqual({
        ref: t.reference, debits: 1, credits: 1, dAmt: t.amount, cAmt: t.amount,
      });
    } else {
      expect({ ref: t.reference, status: t.status, postings: r ? r.debits + r.credits : 0 }).toEqual({ ref: t.reference, status: t.status, postings: 0 });
    }
  }
}
