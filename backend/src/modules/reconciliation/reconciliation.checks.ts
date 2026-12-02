import { Types, type ClientSession, type PipelineStage } from 'mongoose';
import { env } from '../../config/env';
import { addMinutes } from '../../shared/utils/time';
import { LedgerEntryModel } from '../ledger/ledger.model';
import { TransactionModel } from '../transactions/transaction.model';
import { WalletModel, type WalletDoc } from '../wallets/wallet.model';
import type { Discrepancy } from './reconciliation-report.model';

/**
 * Reconciliation checks. Every query runs in a SNAPSHOT session, so all checks observe the
 * same point in time even while transfers keep committing (no false positives from reading
 * a wallet before and its ledger after a concurrent transfer). Heavy lifting is pushed into
 * aggregation pipelines; only discrepancies come back to the application.
 */

export interface CheckScope {
  walletId?: Types.ObjectId;
}

export interface CheckResult {
  discrepancies: Discrepancy[];
  walletsChecked: number;
  transactionsChecked: number;
  ledgerEntriesChecked: number;
  totalDebits: number;
  totalCredits: number;
  netByCurrency: Record<string, number>;
}

const LIMIT = 1_000;

interface LedgerWalletAgg {
  _id: Types.ObjectId;
  credits: number;
  debits: number;
  count: number;
  minSeq: number;
  maxSeq: number;
  lastBalanceAfter: number;
}

/** 1. Snapshot vs ledger, sequence contiguity, last balanceAfter, non-negative user balances. */
async function checkWallets(session: ClientSession, scope: CheckScope, out: Discrepancy[]) {
  const match: PipelineStage[] = scope.walletId ? [{ $match: { walletId: scope.walletId } }] : [];
  const ledger = await LedgerEntryModel.aggregate<LedgerWalletAgg>([
    ...match,
    { $sort: { walletId: 1, sequence: -1 } },
    {
      $group: {
        _id: '$walletId',
        credits: { $sum: { $cond: [{ $eq: ['$direction', 'CREDIT'] }, '$amount', 0] } },
        debits: { $sum: { $cond: [{ $eq: ['$direction', 'DEBIT'] }, '$amount', 0] } },
        count: { $sum: 1 },
        minSeq: { $min: '$sequence' },
        maxSeq: { $max: '$sequence' },
        lastBalanceAfter: { $first: '$balanceAfter' },
      },
    },
  ])
    .allowDiskUse(true)
    .session(session);
  const byWallet = new Map(ledger.map((l) => [l._id.toString(), l]));

  const wallets = await WalletModel.find(scope.walletId ? { _id: scope.walletId } : {}).session(session).lean<WalletDoc[]>();
  const netByCurrency: Record<string, number> = {};
  for (const w of wallets) {
    const id = w._id.toString();
    const l = byWallet.get(id);
    byWallet.delete(id);
    const ledgerBalance = (l?.credits ?? 0) - (l?.debits ?? 0);
    netByCurrency[w.currency] = (netByCurrency[w.currency] ?? 0) + w.balance;

    if (ledgerBalance !== w.balance) {
      out.push({
        type: 'BALANCE_MISMATCH',
        severity: 'CRITICAL',
        walletId: id,
        currency: w.currency,
        expected: ledgerBalance,
        actual: w.balance,
        message: `Snapshot balance ${w.balance} ≠ ledger balance ${ledgerBalance} (difference ${w.balance - ledgerBalance})`,
      });
    }
    if (w.type === 'USER' && w.balance < 0) {
      out.push({ type: 'NEGATIVE_BALANCE', severity: 'CRITICAL', walletId: id, actual: w.balance, message: 'User wallet balance is negative' });
    }
    const count = l?.count ?? 0;
    if (count !== w.entrySequence || (count > 0 && (l!.minSeq !== 1 || l!.maxSeq !== count))) {
      out.push({
        type: count < w.entrySequence ? 'MISSING_LEDGER_ENTRIES' : 'SEQUENCE_MISMATCH',
        severity: 'CRITICAL',
        walletId: id,
        expected: { entries: w.entrySequence, sequence: `1..${w.entrySequence}` },
        actual: { entries: count, minSeq: l?.minSeq ?? null, maxSeq: l?.maxSeq ?? null },
        message: `Wallet expects ${w.entrySequence} contiguous postings, ledger has ${count}`,
      });
    }
    if (l && l.lastBalanceAfter !== w.balance) {
      out.push({
        type: 'LAST_BALANCE_AFTER_MISMATCH',
        severity: 'HIGH',
        walletId: id,
        expected: w.balance,
        actual: l.lastBalanceAfter,
        message: 'Latest posting balanceAfter does not equal the wallet snapshot',
      });
    }
  }
  // Postings for wallets that do not exist.
  for (const [walletId, l] of byWallet) {
    out.push({ type: 'ORPHAN_LEDGER_ENTRY', severity: 'CRITICAL', walletId, actual: { entries: l.count }, message: 'Ledger postings reference a missing wallet' });
  }
  const totals = ledger.reduce((acc, l) => ({ d: acc.d + l.debits, c: acc.c + l.credits, n: acc.n + l.count }), { d: 0, c: 0, n: 0 });
  return { walletsChecked: wallets.length, netByCurrency, totals };
}

/** 2. Per-transaction postings: COMPLETED ⇒ exactly one balanced DEBIT/CREDIT pair on the right wallets; otherwise none. */
async function checkTransactions(session: ClientSession, scope: CheckScope, out: Discrepancy[]) {
  const scopeMatch = scope.walletId ? { participantWalletIds: scope.walletId } : {};
  const onlyDirection = (dir: string) => ({ $filter: { input: '$entries', cond: { $eq: ['$$this.direction', dir] } } });
  const rows = await TransactionModel.aggregate<{
    _id: Types.ObjectId;
    reference: string;
    status: string;
    amount: number;
    fromWalletId: Types.ObjectId;
    toWalletId: Types.ObjectId;
    debitCount: number;
    creditCount: number;
    debitSum: number;
    creditSum: number;
    debitWallet: Types.ObjectId | null;
    creditWallet: Types.ObjectId | null;
  }>([
    { $match: scopeMatch },
    {
      $lookup: {
        from: 'ledger_entries',
        localField: '_id',
        foreignField: 'transactionId',
        as: 'entries',
        pipeline: [{ $project: { direction: 1, amount: 1, walletId: 1 } }],
      },
    },
    {
      $project: {
        reference: 1,
        status: 1,
        amount: 1,
        fromWalletId: 1,
        toWalletId: 1,
        debitCount: { $size: onlyDirection('DEBIT') },
        creditCount: { $size: onlyDirection('CREDIT') },
        debitSum: { $sum: { $map: { input: onlyDirection('DEBIT'), in: '$$this.amount' } } },
        creditSum: { $sum: { $map: { input: onlyDirection('CREDIT'), in: '$$this.amount' } } },
        debitWallet: { $first: { $map: { input: onlyDirection('DEBIT'), in: '$$this.walletId' } } },
        creditWallet: { $first: { $map: { input: onlyDirection('CREDIT'), in: '$$this.walletId' } } },
      },
    },
    {
      $match: {
        $expr: {
          $or: [
            {
              $and: [
                { $eq: ['$status', 'COMPLETED'] },
                {
                  $or: [
                    { $ne: ['$debitCount', 1] },
                    { $ne: ['$creditCount', 1] },
                    { $ne: ['$debitSum', '$amount'] },
                    { $ne: ['$creditSum', '$amount'] },
                    { $ne: ['$debitWallet', '$fromWalletId'] },
                    { $ne: ['$creditWallet', '$toWalletId'] },
                  ],
                },
              ],
            },
            { $and: [{ $ne: ['$status', 'COMPLETED'] }, { $gt: [{ $add: ['$debitCount', '$creditCount'] }, 0] }] },
          ],
        },
      },
    },
    { $limit: LIMIT },
  ])
    .allowDiskUse(true)
    .session(session);

  for (const r of rows) {
    const base = { transactionId: r._id.toString(), reference: r.reference };
    if (r.status !== 'COMPLETED') {
      out.push({ ...base, type: 'INCONSISTENT_TRANSACTION_STATE', severity: 'CRITICAL', expected: 'no postings', actual: { status: r.status, postings: r.debitCount + r.creditCount }, message: `${r.status} transaction has ledger postings` });
    } else if (r.debitCount === 0 && r.creditCount === 0) {
      out.push({ ...base, type: 'MISSING_LEDGER_ENTRIES', severity: 'CRITICAL', expected: 2, actual: 0, message: 'COMPLETED transaction has no ledger postings' });
    } else if (r.debitSum !== r.creditSum || r.debitSum !== r.amount || r.debitCount !== 1 || r.creditCount !== 1) {
      out.push({
        ...base,
        type: r.debitCount > 1 || r.creditCount > 1 ? 'DUPLICATE_LEDGER_ENTRY' : 'UNBALANCED_TRANSACTION',
        severity: 'CRITICAL',
        expected: { debit: r.amount, credit: r.amount, postings: 2 },
        actual: { debit: r.debitSum, credit: r.creditSum, debits: r.debitCount, credits: r.creditCount },
        message: 'Transaction postings are not one balanced DEBIT/CREDIT pair for the transaction amount',
      });
    } else {
      out.push({ ...base, type: 'LEDGER_WALLET_MISMATCH', severity: 'CRITICAL', message: 'Postings are on different wallets than the transaction parties' });
    }
  }
  return TransactionModel.countDocuments(scopeMatch).session(session);
}

/** 3. Postings whose transaction does not exist. */
async function checkOrphans(session: ClientSession, scope: CheckScope, out: Discrepancy[]) {
  const rows = await LedgerEntryModel.aggregate<{ _id: Types.ObjectId; count: number }>([
    ...(scope.walletId ? [{ $match: { walletId: scope.walletId } }] : []),
    { $group: { _id: '$transactionId', count: { $sum: 1 } } },
    { $lookup: { from: 'transactions', localField: '_id', foreignField: '_id', as: 'tx', pipeline: [{ $project: { _id: 1 } }] } },
    { $match: { tx: { $size: 0 } } },
    { $limit: LIMIT },
  ]).session(session);
  for (const r of rows) {
    out.push({ type: 'ORPHAN_LEDGER_ENTRY', severity: 'CRITICAL', transactionId: r._id.toString(), actual: { postings: r.count }, message: 'Ledger postings reference a missing transaction' });
  }
}

/** 4. Refund links: original ↔ refund must point at each other and the refund must be COMPLETED. */
async function checkRefundLinks(session: ClientSession, scope: CheckScope, out: Discrepancy[]) {
  const rows = await TransactionModel.aggregate<{ _id: Types.ObjectId; reference: string; refundTransactionId: Types.ObjectId; refund: { status: string; relatedTransactionId: Types.ObjectId | null; type: string }[] }>([
    { $match: { refundTransactionId: { $ne: null }, ...(scope.walletId ? { participantWalletIds: scope.walletId } : {}) } },
    { $lookup: { from: 'transactions', localField: 'refundTransactionId', foreignField: '_id', as: 'refund', pipeline: [{ $project: { status: 1, relatedTransactionId: 1, type: 1 } }] } },
    { $limit: LIMIT },
  ]).session(session);
  for (const r of rows) {
    const refund = r.refund[0];
    if (!refund || refund.status !== 'COMPLETED' || refund.type !== 'REFUND_SIMULATION' || !refund.relatedTransactionId?.equals(r._id)) {
      out.push({ type: 'REFUND_LINK_MISMATCH', severity: 'HIGH', transactionId: r._id.toString(), reference: r.reference, message: 'Refunded transfer does not link to a completed refund that links back' });
    }
  }
}

/** 5. PROCESSING transactions older than the stale threshold. */
async function checkStale(session: ClientSession, scope: CheckScope, out: Discrepancy[]) {
  const stale = await TransactionModel.find({
    status: 'PROCESSING',
    createdAt: { $lt: addMinutes(new Date(), -env.STALE_TRANSACTION_MINUTES) },
    ...(scope.walletId ? { participantWalletIds: scope.walletId } : {}),
  })
    .limit(LIMIT)
    .session(session)
    .lean();
  for (const t of stale) {
    out.push({ type: 'STALE_TRANSACTION', severity: 'MEDIUM', transactionId: t._id.toString(), reference: t.reference, message: 'Transaction stuck in PROCESSING (no funds moved; recovery job will cancel it)' });
  }
}

export async function runChecks(session: ClientSession, scope: CheckScope = {}): Promise<CheckResult> {
  const discrepancies: Discrepancy[] = [];
  const wallets = await checkWallets(session, scope, discrepancies);
  const transactionsChecked = await checkTransactions(session, scope, discrepancies);
  await checkOrphans(session, scope, discrepancies);
  await checkRefundLinks(session, scope, discrepancies);
  await checkStale(session, scope, discrepancies);

  // 6. Global double-entry invariants (full runs only).
  if (!scope.walletId) {
    if (wallets.totals.d !== wallets.totals.c) {
      discrepancies.push({ type: 'GLOBAL_IMBALANCE', severity: 'CRITICAL', expected: wallets.totals.d, actual: wallets.totals.c, message: 'Total debits ≠ total credits across the ledger' });
    }
    for (const [currency, net] of Object.entries(wallets.netByCurrency)) {
      if (net !== 0) {
        discrepancies.push({ type: 'GLOBAL_IMBALANCE', severity: 'CRITICAL', currency, expected: 0, actual: net, message: `Wallet snapshots in ${currency} do not net to zero` });
      }
    }
  }
  return {
    discrepancies,
    walletsChecked: wallets.walletsChecked,
    transactionsChecked,
    ledgerEntriesChecked: wallets.totals.n,
    totalDebits: wallets.totals.d,
    totalCredits: wallets.totals.c,
    netByCurrency: wallets.netByCurrency,
  };
}
