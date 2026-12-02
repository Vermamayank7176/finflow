import { Types } from 'mongoose';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { NotFoundError } from '../../shared/errors/app-error';
import { formatMinor } from '../../shared/utils/money';
import { addDays, startOfUtcDay, utcDay } from '../../shared/utils/time';
import { notificationService } from '../notifications/notification.service';
import { TransactionModel } from '../transactions/transaction.model';
import { toTransactionDto } from '../transactions/transaction.dto';
import { walletRepository } from '../wallets/wallet.repository';
import { toWalletDto } from '../wallets/wallet.dto';

const DASHBOARD_TTL = 60;
const DAYS = 30;

export interface UserStats {
  currency: string;
  totals: { incoming: number; outgoing: number; incomingCount: number; outgoingCount: number };
  last30Days: { incoming: number; outgoing: number };
  daily: { date: string; incoming: number; outgoing: number }[];
  recentTransactions: ReturnType<typeof toTransactionDto>[];
  generatedAt: string;
}

/** Fills every day of the window, so charts never have holes. */
export const fillDays = (rows: { date: string; incoming: number; outgoing: number }[], days: number, end = new Date()) => {
  const byDate = new Map(rows.map((r) => [r.date, r]));
  return Array.from({ length: days }, (_, i) => {
    const date = utcDay(addDays(startOfUtcDay(end), i - days + 1));
    return byDate.get(date) ?? { date, incoming: 0, outgoing: 0 };
  });
};

async function computeUserStats(walletId: Types.ObjectId, currency: string): Promise<UserStats> {
  const since = addDays(startOfUtcDay(), -(DAYS - 1));
  const direction = { $cond: [{ $eq: ['$toWalletId', walletId] }, 'in', 'out'] };
  const [agg] = await TransactionModel.aggregate<{
    totals: { _id: 'in' | 'out'; amount: number; count: number }[];
    daily: { _id: { date: string; dir: 'in' | 'out' }; amount: number }[];
  }>([
    { $match: { participantWalletIds: walletId, status: 'COMPLETED' } },
    {
      $facet: {
        totals: [{ $group: { _id: direction, amount: { $sum: '$amount' }, count: { $sum: 1 } } }],
        daily: [
          { $match: { createdAt: { $gte: since } } },
          { $group: { _id: { date: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, dir: direction }, amount: { $sum: '$amount' } } },
        ],
      },
    },
  ]);
  const recent = await TransactionModel.find({ participantWalletIds: walletId }).sort({ createdAt: -1 }).limit(5).lean();
  const total = (dir: 'in' | 'out') => agg?.totals.find((t) => t._id === dir);
  const rows = new Map<string, { date: string; incoming: number; outgoing: number }>();
  for (const d of agg?.daily ?? []) {
    const row = rows.get(d._id.date) ?? { date: d._id.date, incoming: 0, outgoing: 0 };
    if (d._id.dir === 'in') row.incoming += d.amount;
    else row.outgoing += d.amount;
    rows.set(d._id.date, row);
  }
  const daily = fillDays([...rows.values()], DAYS);
  return {
    currency,
    totals: {
      incoming: total('in')?.amount ?? 0,
      outgoing: total('out')?.amount ?? 0,
      incomingCount: total('in')?.count ?? 0,
      outgoingCount: total('out')?.count ?? 0,
    },
    last30Days: {
      incoming: daily.reduce((s, d) => s + d.incoming, 0),
      outgoing: daily.reduce((s, d) => s + d.outgoing, 0),
    },
    daily,
    recentTransactions: recent.map((t) => toTransactionDto(t, walletId.toString())),
    generatedAt: new Date().toISOString(),
  };
}

export const analyticsService = {
  /**
   * User dashboard. The BALANCE is always read fresh from MongoDB; only the aggregates are
   * cached (60 s, invalidated by the analytics consumer when an event touches this user).
   */
  async userDashboard(userId: string) {
    const wallet = await walletRepository.findByUserId(userId);
    if (!wallet) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
    const [stats, unread] = await Promise.all([
      cache.getOrSet(CacheKeys.userDashboard(userId), DASHBOARD_TTL, () => computeUserStats(wallet._id, wallet.currency)),
      notificationService.unreadCount(userId),
    ]);
    return {
      wallet: toWalletDto(wallet),
      stats,
      formatted: {
        incoming: formatMinor(stats.totals.incoming, wallet.currency),
        outgoing: formatMinor(stats.totals.outgoing, wallet.currency),
      },
      unreadNotifications: unread.unread,
    };
  },
};
