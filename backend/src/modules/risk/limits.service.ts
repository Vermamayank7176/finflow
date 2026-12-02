import { Types, type ClientSession } from 'mongoose';
import { z } from 'zod';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { isDuplicateKeyError } from '../../infrastructure/database/transaction';
import { AppError, BusinessRuleError } from '../../shared/errors/app-error';
import { formatMinor } from '../../shared/utils/money';
import { addDays, utcDay } from '../../shared/utils/time';
import type { UserDoc } from '../users/user.model';
import { DailyUsageModel } from './daily-usage.model';
import { SystemSettingModel } from './system-setting.model';

const SETTING_ID = 'transfer_limits';

const minor = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const transferLimitsSchema = z
  .object({
    minAmount: minor,
    maxAmount: minor,
    dailyAmountLimit: minor,
    dailyCountLimit: z.number().int().positive().max(10_000),
    newAccountAgeDays: z.number().int().min(0).max(365),
    newAccountMaxAmount: minor,
    newAccountDailyAmountLimit: minor,
    largeTransferThreshold: minor,
  })
  .refine((l) => l.minAmount <= l.maxAmount, { message: 'minAmount must be ≤ maxAmount', path: ['minAmount'] })
  .refine((l) => l.maxAmount <= l.dailyAmountLimit, { message: 'maxAmount must be ≤ dailyAmountLimit', path: ['maxAmount'] });

export type TransferLimits = z.infer<typeof transferLimitsSchema>;

/** Defaults in minor units (INR paise): ₹1 min, ₹1,00,000 per transfer, ₹2,00,000/day, 50/day. */
export const DEFAULT_LIMITS: TransferLimits = {
  minAmount: 100,
  maxAmount: 10_000_000,
  dailyAmountLimit: 20_000_000,
  dailyCountLimit: 50,
  newAccountAgeDays: 7,
  newAccountMaxAmount: 2_500_000,
  newAccountDailyAmountLimit: 5_000_000,
  largeTransferThreshold: 5_000_000,
};

export interface EffectiveLimits {
  minAmount: number;
  maxAmount: number;
  dailyAmountLimit: number;
  dailyCountLimit: number;
  newAccount: boolean;
  source: { global: TransferLimits; override: UserDoc['limitsOverride'] | null };
}

const LIMITS_TTL = 60;

export const limitsService = {
  async getGlobalLimits(): Promise<TransferLimits & { version: number }> {
    return cache.getOrSet(CacheKeys.transferLimits(), LIMITS_TTL, async () => {
      const doc = await SystemSettingModel.findById(SETTING_ID).lean();
      return doc ? { ...DEFAULT_LIMITS, ...(doc.value as Partial<TransferLimits>), version: doc.version } : { ...DEFAULT_LIMITS, version: 0 };
    });
  },

  /** Compare-and-set update: rejects if another admin changed limits since `expectedVersion`. */
  async updateGlobalLimits(next: TransferLimits, expectedVersion: number, actorId: string, session: ClientSession) {
    const filter = { _id: SETTING_ID, version: expectedVersion };
    try {
      const doc = await SystemSettingModel.findOneAndUpdate(
        filter,
        { $set: { value: next, updatedBy: new Types.ObjectId(actorId) }, $inc: { version: 1 } },
        { upsert: expectedVersion === 0, returnDocument: 'after', lean: true, session },
      );
      if (!doc) throw new AppError('CONCURRENT_MODIFICATION', 'Limits were changed by someone else. Reload and retry.');
      return { ...(doc.value as TransferLimits), version: doc.version };
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new AppError('CONCURRENT_MODIFICATION', 'Limits were changed by someone else. Reload and retry.');
      throw err;
    }
  },

  invalidateCache: () => cache.del(CacheKeys.transferLimits()),

  /** Global limits ∩ per-user override ∩ new-account restrictions (the strictest wins). */
  async effectiveFor(user: Pick<UserDoc, 'createdAt' | 'limitsOverride'>): Promise<EffectiveLimits> {
    const global = await this.getGlobalLimits();
    const o = user.limitsOverride ?? null;
    let maxAmount = o?.maxTransferAmount ?? global.maxAmount;
    let dailyAmountLimit = o?.dailyAmountLimit ?? global.dailyAmountLimit;
    const dailyCountLimit = o?.dailyCountLimit ?? global.dailyCountLimit;
    const ageMs = Date.now() - new Date(user.createdAt).getTime();
    const newAccount = ageMs < global.newAccountAgeDays * 86_400_000;
    if (newAccount) {
      maxAmount = Math.min(maxAmount, global.newAccountMaxAmount);
      dailyAmountLimit = Math.min(dailyAmountLimit, global.newAccountDailyAmountLimit);
    }
    return { minAmount: global.minAmount, maxAmount, dailyAmountLimit, dailyCountLimit, newAccount, source: { global, override: o } };
  },

  /** Per-transfer limits (pre-check, no I/O). */
  assertAmountWithinLimits(amount: number, currency: string, limits: EffectiveLimits): void {
    if (amount < limits.minAmount) {
      throw new BusinessRuleError('TRANSFER_LIMIT_EXCEEDED', `Minimum amount is ${formatMinor(limits.minAmount, currency)}`, {
        limit: 'MIN_AMOUNT',
        minAmount: limits.minAmount,
      });
    }
    if (amount > limits.maxAmount) {
      throw new BusinessRuleError(
        'TRANSFER_LIMIT_EXCEEDED',
        `Maximum per transaction is ${formatMinor(limits.maxAmount, currency)}${limits.newAccount ? ' for new accounts' : ''}`,
        { limit: 'MAX_AMOUNT', maxAmount: limits.maxAmount, newAccount: limits.newAccount },
      );
    }
    if (amount > limits.dailyAmountLimit) {
      throw new BusinessRuleError('TRANSFER_LIMIT_EXCEEDED', 'Amount exceeds your daily limit', { limit: 'DAILY_AMOUNT', dailyAmountLimit: limits.dailyAmountLimit });
    }
  },

  /**
   * Atomically reserves daily usage INSIDE the transfer transaction.
   * Conditional upsert: matches today's doc only if adding this transfer stays within both
   * limits. If today's doc exists but the condition fails, the upsert tries to insert a
   * duplicate {walletId, day} → E11000 → limit exceeded. No read-then-check race.
   */
  async reserveDailyUsage(walletId: Types.ObjectId, amount: number, limits: EffectiveLimits, session: ClientSession): Promise<void> {
    const day = utcDay();
    try {
      await DailyUsageModel.findOneAndUpdate(
        {
          walletId,
          day,
          outgoingAmount: { $lte: limits.dailyAmountLimit - amount },
          outgoingCount: { $lte: limits.dailyCountLimit - 1 },
        },
        { $inc: { outgoingAmount: amount, outgoingCount: 1 }, $setOnInsert: { expiresAt: addDays(new Date(), 45) } },
        { upsert: true, session, returnDocument: 'after', lean: true },
      );
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      // The server aborts a transaction after a write error, so diagnose OUTSIDE the session.
      const usage = await DailyUsageModel.findOne({ walletId, day }).lean();
      const countExceeded = (usage?.outgoingCount ?? 0) >= limits.dailyCountLimit;
      throw new BusinessRuleError(
        'TRANSFER_LIMIT_EXCEEDED',
        countExceeded ? `Daily transaction count limit (${limits.dailyCountLimit}) reached` : 'This transfer would exceed your daily amount limit',
        {
          limit: countExceeded ? 'DAILY_COUNT' : 'DAILY_AMOUNT',
          usedToday: usage?.outgoingAmount ?? 0,
          countToday: usage?.outgoingCount ?? 0,
          dailyAmountLimit: limits.dailyAmountLimit,
          dailyCountLimit: limits.dailyCountLimit,
        },
      );
    }
  },

  async usageToday(walletId: Types.ObjectId) {
    const usage = await DailyUsageModel.findOne({ walletId, day: utcDay() }).lean();
    return { day: utcDay(), outgoingAmount: usage?.outgoingAmount ?? 0, outgoingCount: usage?.outgoingCount ?? 0 };
  },
};
