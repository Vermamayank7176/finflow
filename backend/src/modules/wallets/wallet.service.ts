import { runInTransaction } from '../../infrastructure/database/transaction';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { AppError, NotFoundError } from '../../shared/errors/app-error';
import { buildPagination, type Paginated } from '../../shared/http/pagination';
import { formatMinor } from '../../shared/utils/money';
import { env } from '../../config/env';
import { auditService, currentAdminRole } from '../audit';
import { buildEvent } from '../events/event-types';
import { ledgerService, toLedgerEntryDto, type LedgerEntryDto, type LedgerDirection } from '../ledger';
import { enqueueEvents, notifyOutbox } from '../outbox/outbox.writer';
import { limitsService } from '../risk/limits.service';
import { userRepository } from '../users/user.repository';
import { walletRepository } from './wallet.repository';
import { toWalletDto, type WalletDto } from './wallet.dto';

export interface LedgerQuery {
  page: number;
  limit: number;
  sortOrder: 'asc' | 'desc';
  direction?: LedgerDirection;
  type?: string;
  from?: Date;
  to?: Date;
}

const requireWallet = async (userId: string) => {
  const wallet = await walletRepository.findByUserId(userId);
  if (!wallet) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
  return wallet;
};

export const walletService = {
  /** Creates the simulated settlement wallet for every supported currency (idempotent). */
  async bootstrapSystemWallets(): Promise<void> {
    for (const currency of env.SUPPORTED_CURRENCIES) await walletRepository.ensureSystemWallet(currency);
  },

  getWallet: async (userId: string): Promise<WalletDto> => toWalletDto(await requireWallet(userId)),

  /** Always read from the primary — balances are NEVER served from cache. */
  async getBalance(userId: string) {
    const w = await requireWallet(userId);
    return {
      walletId: w._id.toString(),
      currency: w.currency,
      balance: w.balance,
      balanceFormatted: formatMinor(w.balance, w.currency),
      status: w.status,
      asOf: new Date().toISOString(),
    };
  },

  /** Wallet + ledger proof (ledger-derived balance vs snapshot) + today's usage + limits. */
  async getSummary(userId: string) {
    const [wallet, user] = await Promise.all([requireWallet(userId), userRepository.findById(userId)]);
    const [totals, usage, limits] = await Promise.all([
      ledgerService.walletTotals(wallet._id),
      limitsService.usageToday(wallet._id),
      limitsService.effectiveFor(user!),
    ]);
    return {
      wallet: toWalletDto(wallet),
      ledger: {
        totalCredits: totals.credits,
        totalDebits: totals.debits,
        ledgerBalance: totals.balance,
        entries: totals.entries,
        snapshotMatchesLedger: totals.balance === wallet.balance && totals.maxSequence === wallet.entrySequence,
      },
      usageToday: { ...usage, remainingAmount: Math.max(0, limits.dailyAmountLimit - usage.outgoingAmount), remainingCount: Math.max(0, limits.dailyCountLimit - usage.outgoingCount) },
      limits: { minAmount: limits.minAmount, maxAmount: limits.maxAmount, dailyAmountLimit: limits.dailyAmountLimit, dailyCountLimit: limits.dailyCountLimit, newAccount: limits.newAccount },
    };
  },

  async listLedger(userId: string, q: LedgerQuery): Promise<Paginated<LedgerEntryDto>> {
    const wallet = await requireWallet(userId);
    const { items, total } = await ledgerService.list(
      { walletId: wallet._id, direction: q.direction, transactionType: q.type, from: q.from, to: q.to },
      q,
      q.sortOrder,
    );
    return { items: items.map(toLedgerEntryDto), pagination: buildPagination(q, total) };
  },

  /**
   * Admin freeze/unfreeze. Compare-and-set on the status (and on `version` when the client
   * supplies expectedVersion), state change + WALLET_FROZEN/UNFROZEN event + audit in one transaction.
   */
  async setFrozen(walletId: string, freeze: boolean, reason: string, actorId: string, expectedVersion?: number): Promise<WalletDto> {
    const wallet = await walletRepository.findById(walletId);
    if (!wallet || wallet.type !== 'USER' || !wallet.userId) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
    if (wallet.status === 'CLOSED') throw new AppError('WALLET_CLOSED', 'Closed wallets cannot change status');
    if (freeze && wallet.status === 'FROZEN') throw new AppError('WALLET_ALREADY_FROZEN', 'Wallet is already frozen');
    if (!freeze && wallet.status !== 'FROZEN') throw new AppError('WALLET_NOT_FROZEN', 'Wallet is not frozen');
    const ownerId = wallet.userId.toString();

    const updated = await runInTransaction(
      async (session) => {
        const u = await walletRepository.setStatus(
          { walletId, expectedVersion, from: freeze ? 'ACTIVE' : 'FROZEN', to: freeze ? 'FROZEN' : 'ACTIVE', reason, actorId },
          session,
        );
        if (!u) throw new AppError('CONCURRENT_MODIFICATION', 'Wallet was modified concurrently. Reload and retry.');
        await enqueueEvents(
          [buildEvent(freeze ? 'WALLET_FROZEN' : 'WALLET_UNFROZEN', { type: 'wallet', id: walletId }, { walletId, userId: ownerId, reason, actorId })],
          session,
        );
        await auditService.record(
          {
            action: freeze ? 'WALLET_FROZEN' : 'WALLET_UNFROZEN',
            targetType: 'wallet',
            targetId: walletId,
            actorId,
            actorRole: currentAdminRole(),
            metadata: { reason, ownerId, previousStatus: wallet.status, version: u.version },
          },
          session,
        );
        return u;
      },
      { label: freeze ? 'wallet.freeze' : 'wallet.unfreeze' },
    );
    notifyOutbox();
    await cache.del(CacheKeys.userDashboard(ownerId), CacheKeys.adminDashboard());
    return toWalletDto(updated);
  },
};
