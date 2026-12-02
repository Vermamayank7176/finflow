import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { addDays, startOfUtcDay, utcDay } from '../../shared/utils/time';
import { outboxService } from '../outbox/outbox.service';
import { reconciliationService } from '../reconciliation/reconciliation.service';
import { RiskFlagModel } from '../risk/risk-flag.model';
import { riskService } from '../risk/risk.service';
import { TransactionModel } from '../transactions/transaction.model';
import { UserModel } from '../users/user.model';
import { WalletModel } from '../wallets/wallet.model';
import { DailySummaryModel, type DailySummaryDoc } from './daily-summary.model';

export type DaySummary = Omit<DailySummaryDoc, '_id' | 'generatedAt'>;

/** Aggregates one UTC day from source collections (indexed by createdAt). */
export async function computeDay(day: string): Promise<DaySummary> {
  const start = new Date(`${day}T00:00:00.000Z`);
  const end = addDays(start, 1);
  const range = { $gte: start, $lt: end };
  const [rows, newUsers, riskFlagsRaised] = await Promise.all([
    TransactionModel.aggregate<{ _id: { type: string; status: string; currency: string }; count: number; amount: number }>([
      { $match: { createdAt: range } },
      { $group: { _id: { type: '$type', status: '$status', currency: '$currency' }, count: { $sum: 1 }, amount: { $sum: '$amount' } } },
    ]),
    UserModel.countDocuments({ createdAt: range }),
    RiskFlagModel.countDocuments({ createdAt: range }),
  ]);
  const count = (type: string, status: string) => rows.filter((r) => r._id.type === type && r._id.status === status).reduce((s, r) => s + r.count, 0);
  const transferVolume: Record<string, number> = {};
  for (const r of rows) {
    if (r._id.type === 'TRANSFER' && r._id.status === 'COMPLETED') transferVolume[r._id.currency] = (transferVolume[r._id.currency] ?? 0) + r.amount;
  }
  return {
    day,
    transfersCompleted: count('TRANSFER', 'COMPLETED'),
    transfersFailed: count('TRANSFER', 'FAILED'),
    transferVolume,
    deposits: count('DEPOSIT_SIMULATION', 'COMPLETED'),
    withdrawals: count('WITHDRAWAL_SIMULATION', 'COMPLETED'),
    refunds: count('REFUND_SIMULATION', 'COMPLETED'),
    newUsers,
    riskFlagsRaised,
  };
}

export const dailySummaryService = {
  /** Materialises yesterday and today (idempotent upserts) — run by the scheduler. */
  async materialize(days = 2) {
    const written: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const day = utcDay(addDays(new Date(), -i));
      const summary = await computeDay(day);
      await DailySummaryModel.updateOne({ day }, { $set: { ...summary, generatedAt: new Date() } }, { upsert: true });
      written.push(day);
    }
    return { days: written };
  },

  /** Daily series for charts: rollups for past days, live computation for today/missing days. */
  async series(days: number): Promise<DaySummary[]> {
    const today = utcDay();
    const wanted = Array.from({ length: days }, (_, i) => utcDay(addDays(startOfUtcDay(), i - days + 1)));
    const stored = await DailySummaryModel.find({ day: { $in: wanted, $ne: today } }).lean<DailySummaryDoc[]>();
    const byDay = new Map(stored.map((s) => [s.day, s]));
    return Promise.all(
      wanted.map(async (day) => {
        const s = byDay.get(day);
        if (s && day !== today) {
          const { _id: _i, generatedAt: _g, ...rest } = s;
          return rest;
        }
        return computeDay(day);
      }),
    );
  },
};

export const adminAnalyticsService = {
  /** Admin overview (cached 30 s; invalidated by the analytics consumer on new events). */
  dashboard: () =>
    cache.getOrSet(CacheKeys.adminDashboard(), 30, async () => {
      const [users, wallets, transfers, volume, openFlags, outbox, lastReconciliation, series, today] = await Promise.all([
        UserModel.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
        WalletModel.aggregate<{ _id: string; count: number }>([{ $match: { type: 'USER' } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
        TransactionModel.aggregate<{ _id: string; count: number }>([{ $match: { type: 'TRANSFER' } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
        TransactionModel.aggregate<{ _id: string; amount: number }>([
          { $match: { type: 'TRANSFER', status: 'COMPLETED' } },
          { $group: { _id: '$currency', amount: { $sum: '$amount' } } },
        ]),
        riskService.countOpenBySeverity(),
        outboxService.stats(),
        reconciliationService.latestFull(),
        dailySummaryService.series(14),
        computeDay(utcDay()),
      ]);
      const by = (rows: { _id: string; count: number }[]) => Object.fromEntries(rows.map((r) => [r._id, r.count]));
      const userBy = by(users);
      const walletBy = by(wallets);
      const transferBy = by(transfers);
      const sum = (o: Record<string, number>) => Object.values(o).reduce((s, v) => s + v, 0);
      return {
        users: { total: sum(userBy), active: userBy.ACTIVE ?? 0, suspended: userBy.SUSPENDED ?? 0, closed: userBy.CLOSED ?? 0, newToday: today.newUsers },
        wallets: { total: sum(walletBy), active: walletBy.ACTIVE ?? 0, frozen: walletBy.FROZEN ?? 0 },
        transfers: {
          total: sum(transferBy),
          completed: transferBy.COMPLETED ?? 0,
          failed: transferBy.FAILED ?? 0,
          processing: transferBy.PROCESSING ?? 0,
          today: { completed: today.transfersCompleted, failed: today.transfersFailed },
        },
        simulatedVolume: Object.fromEntries(volume.map((v) => [v._id, v.amount])),
        suspiciousActivity: { open: sum(by(openFlags)), bySeverity: by(openFlags) },
        outbox,
        lastReconciliation,
        daily: series,
        generatedAt: new Date().toISOString(),
      };
    }),

  async analytics(days: number) {
    const series = await dailySummaryService.series(days);
    // User growth: cumulative count at the end of each day.
    const firstDay = new Date(`${series[0]!.day}T00:00:00.000Z`);
    let running = await UserModel.countDocuments({ createdAt: { $lt: firstDay } });
    return {
      days,
      daily: series.map((d) => {
        running += d.newUsers;
        return { ...d, totalUsers: running };
      }),
    };
  },
};
