import os from 'node:os';
import { Types, type QueryFilter } from 'mongoose';
import { listJobStatus } from '../../infrastructure/jobs/scheduler';
import { runInTransaction } from '../../infrastructure/database/transaction';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { disconnectUser } from '../../infrastructure/socket/socket-server';
import { AppError, ForbiddenError, NotFoundError } from '../../shared/errors/app-error';
import { buildPagination, escapeRegex, toSkip } from '../../shared/http/pagination';
import { auditService, currentAdminRole } from '../audit';
import { AuditLogModel } from '../audit/audit.model';
import { authService } from '../auth/auth.service';
import { sessionRepository } from '../auth/session.repository';
import { SessionModel } from '../auth/session.model';
import { buildEvent, getEventBus } from '../events';
import { getHealth } from '../health';
import { ledgerService, toLedgerEntryDto, type LedgerFilters } from '../ledger';
import { enqueueEvents, notifyOutbox } from '../outbox/outbox.writer';
import { outboxService } from '../outbox/outbox.service';
import { limitsService, type TransferLimits } from '../risk/limits.service';
import { RiskFlagModel } from '../risk/risk-flag.model';
import { toRiskFlagDto } from '../risk/risk.service';
import { transactionRepository, type TransactionFilters } from '../transactions/transaction.repository';
import { toTransactionDto } from '../transactions/transaction.dto';
import type { TransactionStatus, TransactionType } from '../transactions/transaction.model';
import { recipientCacheKey } from '../users/user.service';
import { toAdminUserDto } from '../users/user.dto';
import { userRepository } from '../users/user.repository';
import { UserModel, type UserDoc, type UserLimitsOverride, type UserRole, type UserStatus } from '../users/user.model';
import { WalletModel, type WalletDoc, type WalletStatus } from '../wallets/wallet.model';
import { toWalletDto } from '../wallets/wallet.dto';

const oid = (id: string) => new Types.ObjectId(id);

/** Batch-loads owners for a page of wallets/transactions (one query, no N+1). */
async function ownersById(ids: (Types.ObjectId | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (unique.length === 0) return new Map<string, UserDoc>();
  const users = await UserModel.find({ _id: { $in: unique.map(oid) } }).lean<UserDoc[]>();
  return new Map(users.map((u) => [u._id.toString(), u]));
}

export const adminService = {
  // ---------------- users ----------------
  async listUsers(
    filters: { search?: string; status?: UserStatus; role?: UserRole },
    page: { page: number; limit: number },
    sort: { sortBy: 'createdAt' | 'fullName' | 'email' | 'lastLoginAt'; sortOrder: 'asc' | 'desc' },
  ) {
    const { items, total } = await userRepository.list(filters, page, sort);
    const wallets = await WalletModel.find({ userId: { $in: items.map((u) => u._id) }, type: 'USER' }).lean<WalletDoc[]>();
    const walletByUser = new Map(wallets.map((w) => [w.userId!.toString(), w]));
    return {
      items: items.map((u) => {
        const w = walletByUser.get(u._id.toString());
        return { ...toAdminUserDto(u), wallet: w ? { id: w._id.toString(), balance: w.balance, currency: w.currency, status: w.status } : null };
      }),
      pagination: buildPagination(page, total),
    };
  },

  async getUser(userId: string) {
    const user = await userRepository.findById(userId);
    if (!user) throw new NotFoundError('USER_NOT_FOUND', 'User not found');
    const [wallet, activeSessions, openFlags, recent] = await Promise.all([
      WalletModel.findOne({ userId: user._id, type: 'USER' }).lean<WalletDoc>(),
      SessionModel.countDocuments({ userId: user._id, revokedAt: null, expiresAt: { $gt: new Date() } }),
      RiskFlagModel.find({ userId: user._id, status: { $in: ['OPEN', 'UNDER_REVIEW'] } }).sort({ createdAt: -1 }).limit(20).lean(),
      transactionRepository.list({ userId: user._id }, { page: 1, limit: 10 }),
    ]);
    const limits = await limitsService.effectiveFor(user);
    return {
      user: toAdminUserDto(user),
      wallet: wallet ? toWalletDto(wallet) : null,
      activeSessions,
      effectiveLimits: { minAmount: limits.minAmount, maxAmount: limits.maxAmount, dailyAmountLimit: limits.dailyAmountLimit, dailyCountLimit: limits.dailyCountLimit, newAccount: limits.newAccount },
      openRiskFlags: openFlags.map(toRiskFlagDto),
      recentTransactions: recent.items.map((t) => toTransactionDto(t, wallet?._id.toString() ?? null, true)),
    };
  },

  /**
   * Suspend / reactivate / close. Compare-and-set on the current status; any non-ACTIVE status
   * revokes every session and bumps tokenVersion so the user is cut off immediately. Audited and
   * announced via USER_STATUS_CHANGED in the same transaction.
   */
  async setUserStatus(userId: string, status: UserStatus, reason: string, actorId: string, actorRole: UserRole = 'ADMIN') {
    if (userId === actorId) throw new AppError('OPERATION_NOT_ALLOWED', 'Administrators cannot change their own status');
    const user = await userRepository.findById(userId);
    if (!user) throw new NotFoundError('USER_NOT_FOUND', 'User not found');
    // Separation of duties: only a SUPER_ADMIN may act on administrator accounts, and the
    // SUPER_ADMIN account itself cannot be suspended or closed through the API.
    if (user.role === 'SUPER_ADMIN') throw new AppError('OPERATION_NOT_ALLOWED', 'A super admin account cannot be changed through the API');
    if (user.role === 'ADMIN' && actorRole !== 'SUPER_ADMIN') throw new ForbiddenError('Only a super admin can change the status of an administrator');
    if (user.status === status) throw new AppError('OPERATION_NOT_ALLOWED', `User is already ${status}`);
    if (user.status === 'CLOSED') throw new AppError('OPERATION_NOT_ALLOWED', 'Closed accounts cannot be reopened');

    const updated = await runInTransaction(
      async (session) => {
        const u = await userRepository.setStatus(userId, user.status, status, reason, session);
        if (!u) throw new AppError('CONCURRENT_MODIFICATION', 'User was modified concurrently. Reload and retry.');
        const revoked = status === 'ACTIVE' ? 0 : await sessionRepository.revokeAllForUser(userId, 'USER_SUSPENDED', { session });
        await enqueueEvents(
          [buildEvent('USER_STATUS_CHANGED', { type: 'user', id: userId }, { userId, previousStatus: user.status, status, reason, actorId })],
          session,
        );
        await auditService.record(
          {
            action: 'USER_STATUS_CHANGED',
            targetType: 'user',
            targetId: userId,
            actorId,
            actorRole: currentAdminRole(),
            metadata: { previousStatus: user.status, status, reason, sessionsRevoked: revoked },
          },
          session,
        );
        return u;
      },
      { label: 'admin.userStatus' },
    );
    notifyOutbox();
    await authService.invalidateAuthCaches(userId);
    await cache.del(recipientCacheKey(user.email), CacheKeys.adminDashboard());
    if (status !== 'ACTIVE') disconnectUser(userId);
    return toAdminUserDto(updated);
  },

  /**
   * SUPER_ADMIN only: promote a user to ADMIN or demote an admin to USER. Nobody can grant
   * SUPER_ADMIN through the API (it is bootstrapped by the seed), change their own role, or
   * change another super admin. Compare-and-set on the current role; audited; the user is
   * alerted. Takes effect on the very next request because authorization reads the role from
   * the database (auth cache invalidated) — live sockets are reconnected to refresh rooms.
   */
  async setUserRole(userId: string, role: 'USER' | 'ADMIN', reason: string, actorId: string) {
    if (userId === actorId) throw new AppError('OPERATION_NOT_ALLOWED', 'You cannot change your own role');
    const user = await userRepository.findById(userId);
    if (!user) throw new NotFoundError('USER_NOT_FOUND', 'User not found');
    if (user.role === 'SUPER_ADMIN') throw new AppError('OPERATION_NOT_ALLOWED', 'A super admin role cannot be changed through the API');
    if (user.role === role) throw new AppError('OPERATION_NOT_ALLOWED', `User is already ${role}`);
    if (user.status !== 'ACTIVE') throw new AppError('OPERATION_NOT_ALLOWED', 'Only active users can be given a different role');

    const updated = await runInTransaction(
      async (session) => {
        const u = await userRepository.setRole(userId, user.role, role, session);
        if (!u) throw new AppError('CONCURRENT_MODIFICATION', 'User was modified concurrently. Reload and retry.');
        await auditService.record(
          { action: 'USER_ROLE_CHANGED', targetType: 'user', targetId: userId, actorId, actorRole: 'SUPER_ADMIN', metadata: { previousRole: user.role, role, reason } },
          session,
        );
        await enqueueEvents([buildEvent('SECURITY_ALERT', { type: 'user', id: userId }, { userId, alert: 'ROLE_CHANGED' })], session);
        return u;
      },
      { label: 'admin.userRole' },
    );
    notifyOutbox();
    await authService.invalidateAuthCaches(userId);
    await cache.del(CacheKeys.adminDashboard());
    disconnectUser(userId);
    return toAdminUserDto(updated);
  },

  async setUserLimits(userId: string, limits: UserLimitsOverride | null, actorId: string) {
    const before = await userRepository.findById(userId);
    if (!before) throw new NotFoundError('USER_NOT_FOUND', 'User not found');
    const updated = await userRepository.setLimitsOverride(userId, limits);
    await auditService.recordSafe({
      action: 'USER_LIMITS_UPDATED',
      targetType: 'user',
      targetId: userId,
      actorId,
      actorRole: currentAdminRole(),
      metadata: { before: before.limitsOverride ?? null, after: limits },
    });
    return toAdminUserDto(updated!);
  },

  // ---------------- wallets ----------------
  async listWallets(filters: { status?: WalletStatus; currency?: string; search?: string }, page: { page: number; limit: number }) {
    const q: QueryFilter<WalletDoc> = { type: 'USER' };
    if (filters.status) q.status = filters.status;
    if (filters.currency) q.currency = filters.currency;
    if (filters.search) {
      const rx = new RegExp(escapeRegex(filters.search.trim()), 'i');
      const users = await UserModel.find({ $or: [{ email: rx }, { fullName: rx }] }).select('_id').limit(500).lean();
      q.userId = { $in: users.map((u) => u._id) };
    }
    const [items, total] = await Promise.all([
      WalletModel.find(q).sort({ updatedAt: -1 }).skip(toSkip(page)).limit(page.limit).lean<WalletDoc[]>(),
      WalletModel.countDocuments(q),
    ]);
    const owners = await ownersById(items.map((w) => w.userId));
    return {
      items: items.map((w) => {
        const o = owners.get(w.userId!.toString());
        return { ...toWalletDto(w), owner: o ? { id: o._id.toString(), fullName: o.fullName, email: o.email, status: o.status } : null };
      }),
      pagination: buildPagination(page, total),
    };
  },

  // ---------------- transactions & ledger ----------------
  async listTransactions(
    filters: { type?: TransactionType; status?: TransactionStatus; userId?: string; walletId?: string; from?: Date; to?: Date; minAmount?: number; maxAmount?: number; search?: string; currency?: string },
    page: { page: number; limit: number },
    sort: { sortBy: 'createdAt' | 'amount'; sortOrder: 'asc' | 'desc' },
  ) {
    const f: TransactionFilters = {
      types: filters.type ? [filters.type] : undefined,
      status: filters.status,
      userId: filters.userId,
      participantWalletId: filters.walletId,
      from: filters.from,
      to: filters.to,
      minAmount: filters.minAmount,
      maxAmount: filters.maxAmount,
      search: filters.search,
      currency: filters.currency,
    };
    const { items, total } = await transactionRepository.list(f, page, sort);
    return { items: items.map((t) => toTransactionDto(t, null, true)), pagination: buildPagination(page, total) };
  },

  async getTransaction(transactionId: string) {
    const tx = await transactionRepository.findById(transactionId);
    if (!tx) throw new NotFoundError('TRANSACTION_NOT_FOUND', 'Transaction not found');
    const [entries, verification, flags, audit, related, refund] = await Promise.all([
      ledgerService.findByTransaction(tx._id),
      ledgerService.verifyTransaction(transactionId),
      RiskFlagModel.find({ transactionId: tx._id }).lean(),
      AuditLogModel.find({ targetType: 'transaction', targetId: transactionId }).sort({ createdAt: 1 }).limit(50).lean(),
      tx.relatedTransactionId ? transactionRepository.findById(tx.relatedTransactionId) : null,
      tx.refundTransactionId ? transactionRepository.findById(tx.refundTransactionId) : null,
    ]);
    return {
      transaction: toTransactionDto(tx, null, true),
      metadata: tx.metadata,
      initiatedBy: { userId: tx.initiatedByUserId.toString(), role: tx.initiatedByRole },
      idempotencyKey: tx.idempotencyKey ?? null,
      ledgerEntries: entries.map(toLedgerEntryDto),
      ledgerVerification: verification,
      relatedTransaction: related ? toTransactionDto(related, null, true) : null,
      refundTransaction: refund ? toTransactionDto(refund, null, true) : null,
      riskFlags: flags.map(toRiskFlagDto),
      auditTrail: audit.map((a) => ({ id: a._id.toString(), action: a.action, actorId: a.actorId?.toString() ?? null, actorRole: a.actorRole, outcome: a.outcome, metadata: a.metadata, createdAt: a.createdAt })),
    };
  },

  async listLedger(filters: LedgerFilters, page: { page: number; limit: number }, sortOrder: 'asc' | 'desc') {
    const { items, total } = await ledgerService.list(filters, page, sortOrder);
    return { items: items.map(toLedgerEntryDto), pagination: buildPagination(page, total) };
  },

  async listAuditLogs(filters: Parameters<typeof auditService.list>[0], page: { page: number; limit: number }) {
    const { items, pagination } = await auditService.list(filters, page);
    const actors = await ownersById(items.map((a) => a.actorId));
    return {
      items: items.map((a) => ({
        id: a._id.toString(),
        actorId: a.actorId?.toString() ?? null,
        actorName: a.actorId ? (actors.get(a.actorId.toString())?.fullName ?? null) : null,
        actorRole: a.actorRole,
        action: a.action,
        targetType: a.targetType,
        targetId: a.targetId ?? null,
        outcome: a.outcome,
        ip: a.ip ?? null,
        userAgent: a.userAgent ?? null,
        requestId: a.requestId ?? null,
        metadata: a.metadata,
        createdAt: a.createdAt,
      })),
      pagination,
    };
  },

  // ---------------- settings ----------------
  async getTransferLimits() {
    return limitsService.getGlobalLimits();
  },

  async updateTransferLimits(next: TransferLimits, expectedVersion: number, actorId: string) {
    const before = await limitsService.getGlobalLimits();
    const updated = await runInTransaction(
      async (session) => {
        const u = await limitsService.updateGlobalLimits(next, expectedVersion, actorId, session);
        await auditService.record(
          { action: 'TRANSFER_LIMITS_UPDATED', targetType: 'system_setting', targetId: 'transfer_limits', actorId, actorRole: currentAdminRole(), metadata: { before, after: next, version: u.version } },
          session,
        );
        return u;
      },
      { label: 'admin.limits' },
    );
    await limitsService.invalidateCache();
    return updated;
  },

  // ---------------- system ----------------
  async systemHealth() {
    const bus = getEventBus();
    const [health, outbox, lag, jobs] = await Promise.all([
      getHealth(),
      outboxService.stats(),
      bus.consumerLag().catch(() => ({})),
      listJobStatus(),
    ]);
    const mem = process.memoryUsage();
    return {
      health,
      eventBus: { transport: bus.name, consumerLag: lag },
      outbox,
      jobs,
      process: {
        pid: process.pid,
        node: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
        loadAverage: os.loadavg(),
        hostname: os.hostname(),
      },
    };
  },
};
