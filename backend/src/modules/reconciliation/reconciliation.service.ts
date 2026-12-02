import mongoose, { Types } from 'mongoose';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { runInTransaction } from '../../infrastructure/database/transaction';
import { AppError, NotFoundError } from '../../shared/errors/app-error';
import { buildPagination, toSkip } from '../../shared/http/pagination';
import { auditService, currentAdminRole } from '../audit';
import { ledgerRepository } from '../ledger';
import { walletRepository } from '../wallets/wallet.repository';
import { toWalletDto } from '../wallets/wallet.dto';
import { runChecks, type CheckScope } from './reconciliation.checks';
import {
  MAX_STORED_DISCREPANCIES,
  ReconciliationReportModel,
  type DiscrepancyType,
  type ReconciliationReportDoc,
} from './reconciliation-report.model';

const toReportDto = (r: ReconciliationReportDoc, withDiscrepancies = true) => ({
  id: r._id.toString(),
  scope: r.scope,
  walletId: r.walletId?.toString() ?? null,
  trigger: r.trigger,
  triggeredBy: r.triggeredBy?.toString() ?? null,
  status: r.status,
  healthy: r.status === 'COMPLETED' && (r.summary?.discrepancyCount ?? 0) === 0,
  startedAt: r.startedAt,
  completedAt: r.completedAt ?? null,
  durationMs: r.durationMs ?? null,
  summary: r.summary,
  ...(withDiscrepancies ? { discrepancies: r.discrepancies, discrepanciesTruncated: r.discrepanciesTruncated } : {}),
  error: r.error ?? null,
});
export type ReconciliationReportDto = ReturnType<typeof toReportDto>;

async function execute(scope: CheckScope, trigger: 'SCHEDULED' | 'MANUAL', triggeredBy: string | null): Promise<ReconciliationReportDto> {
  const started = new Date();
  const report = await ReconciliationReportModel.create({
    scope: scope.walletId ? 'WALLET' : 'FULL',
    walletId: scope.walletId ?? null,
    trigger,
    triggeredBy: triggeredBy ? new Types.ObjectId(triggeredBy) : null,
    status: 'RUNNING',
    startedAt: started,
    summary: {},
  });

  // Snapshot session: all reads see the same cluster time — consistent while traffic continues.
  const session = await mongoose.startSession({ snapshot: true });
  try {
    const result = await runChecks(session, scope);
    const byType: Partial<Record<DiscrepancyType, number>> = {};
    for (const d of result.discrepancies) byType[d.type] = (byType[d.type] ?? 0) + 1;
    const completed = await ReconciliationReportModel.findByIdAndUpdate(
      report._id,
      {
        $set: {
          status: 'COMPLETED',
          completedAt: new Date(),
          durationMs: Date.now() - started.getTime(),
          summary: {
            walletsChecked: result.walletsChecked,
            transactionsChecked: result.transactionsChecked,
            ledgerEntriesChecked: result.ledgerEntriesChecked,
            totalDebits: result.totalDebits,
            totalCredits: result.totalCredits,
            netByCurrency: result.netByCurrency,
            discrepancyCount: result.discrepancies.length,
            byType,
          },
          discrepancies: result.discrepancies.slice(0, MAX_STORED_DISCREPANCIES),
          discrepanciesTruncated: result.discrepancies.length > MAX_STORED_DISCREPANCIES,
        },
      },
      { returnDocument: 'after', lean: true },
    );
    if (!scope.walletId) metrics.reconciliationDiscrepancies.set(result.discrepancies.length);
    if (result.discrepancies.length) {
      logger.error({ reportId: report._id.toString(), count: result.discrepancies.length, byType }, 'Reconciliation found discrepancies');
    }
    await auditService.recordSafe({
      action: 'RECONCILIATION_RUN',
      targetType: scope.walletId ? 'wallet' : 'system',
      targetId: scope.walletId?.toString() ?? null,
      actorId: triggeredBy,
      actorRole: triggeredBy ? currentAdminRole() : 'SYSTEM',
      outcome: 'SUCCESS',
      metadata: { reportId: report._id.toString(), discrepancyCount: result.discrepancies.length, trigger },
    });
    return toReportDto(completed as ReconciliationReportDoc);
  } catch (err) {
    await ReconciliationReportModel.updateOne(
      { _id: report._id },
      { $set: { status: 'FAILED', completedAt: new Date(), durationMs: Date.now() - started.getTime(), error: (err as Error).message } },
    );
    throw err;
  } finally {
    await session.endSession();
  }
}

export const reconciliationService = {
  runFull: (trigger: 'SCHEDULED' | 'MANUAL', triggeredBy: string | null = null) => execute({}, trigger, triggeredBy),

  async reconcileWallet(walletId: string, triggeredBy: string): Promise<ReconciliationReportDto> {
    const wallet = await walletRepository.findById(walletId);
    if (!wallet) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
    return execute({ walletId: wallet._id }, 'MANUAL', triggeredBy);
  },

  async list(page: { page: number; limit: number }, filter: { scope?: 'FULL' | 'WALLET' } = {}) {
    const q = filter.scope ? { scope: filter.scope } : {};
    const [items, total] = await Promise.all([
      ReconciliationReportModel.find(q).sort({ createdAt: -1 }).skip(toSkip(page)).limit(page.limit).select('-discrepancies').lean<ReconciliationReportDoc[]>(),
      ReconciliationReportModel.countDocuments(q),
    ]);
    return { items: items.map((r) => toReportDto(r, false)), pagination: buildPagination(page, total) };
  },

  async get(reportId: string) {
    const report = await ReconciliationReportModel.findById(reportId).lean<ReconciliationReportDoc>();
    if (!report) throw new NotFoundError('REPORT_NOT_FOUND', 'Reconciliation report not found');
    return toReportDto(report);
  },

  latestFull: async () => {
    const r = await ReconciliationReportModel.findOne({ scope: 'FULL', status: 'COMPLETED' }).sort({ createdAt: -1 }).select('-discrepancies').lean<ReconciliationReportDoc>();
    return r ? toReportDto(r, false) : null;
  },

  /**
   * CONTROLLED CORRECTION. The ledger is authoritative, so the only automated fix offered is
   * re-deriving a wallet's balance SNAPSHOT from its postings. Requirements:
   *  - a reason (audited), executed by an admin
   *  - postings must be internally consistent (contiguous sequences, matching last balanceAfter);
   *    otherwise the ledger itself needs manual investigation and nothing is changed
   *  - compare-and-set on the wallet version inside a transaction; full before/after audit
   * Ledger entries and transactions are NEVER modified.
   */
  async resyncSnapshot(walletId: string, reason: string, actorId: string) {
    const result = await runInTransaction(
      async (session) => {
        const wallet = await walletRepository.findById(walletId, session);
        if (!wallet) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
        const totals = await ledgerRepository.walletTotals(wallet._id, session);
        const latest = await ledgerRepository.latestForWallet(wallet._id, session);
        if (totals.entries !== totals.maxSequence || totals.maxSequence !== wallet.entrySequence) {
          throw new AppError('RECONCILIATION_REQUIRED', 'Ledger postings are not contiguous for this wallet; manual investigation required. Nothing was changed.');
        }
        if (latest && latest.balanceAfter !== totals.balance) {
          throw new AppError('RECONCILIATION_REQUIRED', 'Ledger running balance is inconsistent; manual investigation required. Nothing was changed.');
        }
        if (wallet.type === 'USER' && totals.balance < 0) {
          throw new AppError('RECONCILIATION_REQUIRED', 'Ledger-derived balance is negative; manual investigation required.');
        }
        if (totals.balance === wallet.balance) throw new AppError('OPERATION_NOT_ALLOWED', 'Snapshot already matches the ledger; nothing to correct');
        const updated = await walletRepository.resyncBalance(wallet._id, wallet.version, totals.balance, session);
        if (!updated) throw new AppError('CONCURRENT_MODIFICATION', 'Wallet changed during correction; retry');
        await auditService.record(
          {
            action: 'WALLET_SNAPSHOT_RESYNCED',
            targetType: 'wallet',
            targetId: walletId,
            actorId,
            actorRole: currentAdminRole(),
            metadata: { reason, before: wallet.balance, after: totals.balance, difference: wallet.balance - totals.balance, ledgerEntries: totals.entries },
          },
          session,
        );
        return { before: wallet.balance, after: totals.balance, wallet: toWalletDto(updated) };
      },
      { label: 'reconciliation.resync' },
    );
    return result;
  },
};
