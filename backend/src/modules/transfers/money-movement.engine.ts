import { Types as MongooseTypes, type ClientSession, type Types } from 'mongoose';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { isDuplicateKeyError, isTransientTransactionError, runInTransaction } from '../../infrastructure/database/transaction';
import { AppError, BusinessRuleError, isAppError } from '../../shared/errors/app-error';
import { auditService, type AuditAction } from '../audit';
import type { EventEnvelope } from '../events/event-types';
import { idempotencyService, type IdempotencyClaim, type StoredResponse } from '../idempotency';
import { ledgerService } from '../ledger';
import { enqueueEvents, notifyOutbox } from '../outbox/outbox.writer';
import { limitsService, type EffectiveLimits } from '../risk/limits.service';
import { transactionRepository } from '../transactions/transaction.repository';
import { toTransactionDto } from '../transactions/transaction.dto';
import type { TransactionDoc, TransactionType } from '../transactions/transaction.model';
import type { WalletDoc } from '../wallets/wallet.model';
import { walletRepository } from '../wallets/wallet.repository';

export interface Party {
  walletId: Types.ObjectId;
  userId: Types.ObjectId | null;
  name: string;
  /** System settlement wallet: may go negative (it represents the simulated outside world). */
  system: boolean;
}

export interface MovementSpec {
  label: string;
  type: TransactionType;
  amount: number;
  currency: string;
  description: string;
  from: Party;
  to: Party;
  initiator: { userId: string; role: 'USER' | 'ADMIN' };
  claim: IdempotencyClaim;
  idempotencyKey: string;
  /** Perspective of the stored/replayed response. */
  viewerWalletId: string | null;
  viewerIsAdmin: boolean;
  /** When present: per-amount limits pre-check + atomic daily-usage reservation on `from`. */
  limits?: EffectiveLimits;
  relatedTransactionId?: Types.ObjectId;
  metadata?: Record<string, unknown>;
  /** Extra business validation before the atomic phase (throw BusinessRuleError). */
  preChecks?: () => Promise<void> | void;
  /**
   * Extra writes inside the SAME database transaction, run BEFORE the transaction is marked
   * COMPLETED (e.g. claim the original transfer as refunded), so a losing concurrent request
   * fails with a business error rather than tripping a unique index.
   */
  beforeComplete?: (tx: TransactionDoc, session: ClientSession) => Promise<void>;
  completedEvents: (tx: TransactionDoc) => EventEnvelope[];
  failedEvents?: (tx: TransactionDoc, err: AppError) => EventEnvelope[];
  audit: { completed: AuditAction; failed: AuditAction };
}

type Side = 'DEBIT' | 'CREDIT';

/**
 * Explains WHY a party cannot take part (used both as a fast pre-check and to diagnose a
 * conditional update that matched nothing). Returns null if the wallet is usable.
 */
function diagnose(spec: MovementSpec, side: Side, wallet: WalletDoc | null): BusinessRuleError | null {
  const party = side === 'DEBIT' ? spec.from : spec.to;
  const isOwnWallet = party.userId?.toString() === spec.initiator.userId;
  const detail = spec.initiator.role === 'ADMIN' ? { walletStatus: wallet?.status } : undefined;
  if (!wallet) return new BusinessRuleError(side === 'DEBIT' ? 'WALLET_NOT_FOUND' : 'RECIPIENT_NOT_FOUND', 'Wallet not found');
  if (wallet.currency !== spec.currency) {
    return new BusinessRuleError('CURRENCY_MISMATCH', `Wallet currency is ${wallet.currency}, request currency is ${spec.currency}`);
  }
  if (wallet.status !== 'ACTIVE') {
    if (side === 'CREDIT' && !isOwnWallet) {
      return new BusinessRuleError('RECIPIENT_UNAVAILABLE', 'The recipient cannot receive funds at the moment', detail);
    }
    return wallet.status === 'FROZEN'
      ? new BusinessRuleError('WALLET_FROZEN', 'This wallet is frozen. Contact support.', detail)
      : new BusinessRuleError('WALLET_CLOSED', 'This wallet is closed.', detail);
  }
  if (side === 'DEBIT' && !party.system && wallet.balance < spec.amount) {
    return new BusinessRuleError(
      'INSUFFICIENT_BALANCE',
      'Insufficient balance for this transaction',
      isOwnWallet ? { available: wallet.balance, requested: spec.amount } : undefined,
    );
  }
  return null;
}

/** Records the failure: transaction → FAILED, failure event, audit, stored idempotent response. */
async function failMovement(spec: MovementSpec, tx: TransactionDoc, err: AppError): Promise<void> {
  const response: StoredResponse = { statusCode: err.statusCode, body: { success: false, error: err.toJSON() } };
  await runInTransaction(
    async (session) => {
      const failed = await transactionRepository.markFailed(tx._id, { code: err.code, reason: err.message }, session);
      if (failed && spec.failedEvents) await enqueueEvents(spec.failedEvents(failed, err), session);
      await auditService.record(
        {
          action: spec.audit.failed,
          targetType: 'transaction',
          targetId: tx._id.toString(),
          actorId: spec.initiator.userId,
          actorRole: spec.initiator.role,
          outcome: 'FAILURE',
          metadata: { reference: tx.reference, type: spec.type, amount: spec.amount, currency: spec.currency, code: err.code },
        },
        session,
      );
      await idempotencyService.finalize(spec.claim, 'FAILED', response, session, tx._id);
    },
    { label: `${spec.label}.fail` },
  );
  spec.claim.finalized = true;
  metrics.moneyMovementsTotal.inc({ type: spec.type, status: 'FAILED' });
  metrics.moneyMovementFailuresTotal.inc({ type: spec.type, code: err.code });
}

/**
 * THE money-movement engine. Steps:
 *  1. create (or, after a crash, resume) the PROCESSING transaction record
 *  2. business pre-checks — fail fast with a recorded FAILED transaction
 *  3. ONE MongoDB transaction:
 *       conditional debit + conditional credit (ascending walletId order)
 *       → daily-usage reservation → module-specific writes → PROCESSING→COMPLETED
 *       → balanced ledger postings → outbox events → audit → fenced idempotency completion
 *  4. after commit: wake the outbox worker; return the stored response
 * Transient conflicts retry the whole of step 3. Business rejections inside step 3 abort it
 * (nothing was written) and are recorded as FAILED. Infrastructure errors leave the record
 * PROCESSING and release the idempotency lease so a retry with the same key resumes it.
 */
export async function executeMovement(spec: MovementSpec): Promise<StoredResponse> {
  let tx = spec.claim.transactionId ? await transactionRepository.findById(spec.claim.transactionId) : null;
  if (tx && tx.status !== 'PROCESSING') {
    // Finalisation is atomic with the idempotency record, so this indicates manual intervention.
    throw new AppError('DUPLICATE_REQUEST', 'This request has already been finalised');
  }
  if (!tx) {
    try {
      tx = await transactionRepository.createProcessing({
        type: spec.type,
        amount: spec.amount,
        currency: spec.currency,
        fromWalletId: spec.from.walletId,
        toWalletId: spec.to.walletId,
        fromUserId: spec.from.userId,
        toUserId: spec.to.userId,
        fromName: spec.from.name,
        toName: spec.to.name,
        participantWalletIds: [spec.from.walletId, spec.to.walletId],
        initiatedByUserId: new MongooseTypes.ObjectId(spec.initiator.userId),
        initiatedByRole: spec.initiator.role,
        description: spec.description,
        idempotencyKey: spec.idempotencyKey,
        relatedTransactionId: spec.relatedTransactionId ?? null,
        simulated: spec.type !== 'TRANSFER',
        metadata: { ...(spec.metadata ?? {}), ...(spec.type !== 'TRANSFER' ? { simulation: true } : {}) },
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError('IDEMPOTENCY_KEY_CONFLICT', 'This Idempotency-Key has already been used for another transaction');
      }
      throw err;
    }
    await idempotencyService.attachTransaction(spec.claim, tx._id);
  }
  const processing = tx;

  try {
    // ---- 2. pre-checks (cheap reads; the atomic phase re-verifies everything) ----
    if (spec.limits) limitsService.assertAmountWithinLimits(spec.amount, spec.currency, spec.limits);
    await spec.preChecks?.();
    const [fromWallet, toWallet] = await Promise.all([
      walletRepository.findById(spec.from.walletId),
      walletRepository.findById(spec.to.walletId),
    ]);
    const preFailure = diagnose(spec, 'DEBIT', fromWallet) ?? diagnose(spec, 'CREDIT', toWallet);
    if (preFailure) throw preFailure;

    // ---- 3. atomic phase ----
    const response = await runInTransaction(
      async (session) => {
        const ops: { side: Side; party: Party }[] = [
          { side: 'DEBIT' as const, party: spec.from },
          { side: 'CREDIT' as const, party: spec.to },
        ].sort((a, b) => a.party.walletId.toString().localeCompare(b.party.walletId.toString()));

        const after: Partial<Record<Side, WalletDoc>> = {};
        for (const op of ops) {
          const mutation = { walletId: op.party.walletId, amount: spec.amount, currency: spec.currency, session };
          const updated =
            op.side === 'DEBIT'
              ? await walletRepository.applyDebit(mutation, op.party.system)
              : await walletRepository.applyCredit(mutation);
          if (!updated) {
            const current = await walletRepository.findById(op.party.walletId, session);
            throw diagnose(spec, op.side, current) ?? new AppError('CONCURRENT_MODIFICATION', 'Wallet changed during the transaction');
          }
          after[op.side] = updated;
        }

        if (spec.limits) await limitsService.reserveDailyUsage(spec.from.walletId, spec.amount, spec.limits, session);

        await spec.beforeComplete?.(processing, session);
        const completed = await transactionRepository.markCompleted(processing._id, session);
        if (!completed) throw new AppError('INVALID_STATE_TRANSITION', 'Transaction is no longer in PROCESSING state');

        await ledgerService.postDoubleEntry(
          completed,
          [
            { direction: 'DEBIT', walletAfter: after.DEBIT!, amount: spec.amount },
            { direction: 'CREDIT', walletAfter: after.CREDIT!, amount: spec.amount },
          ],
          session,
        );
        await enqueueEvents(spec.completedEvents(completed), session);
        await auditService.record(
          {
            action: spec.audit.completed,
            targetType: 'transaction',
            targetId: completed._id.toString(),
            actorId: spec.initiator.userId,
            actorRole: spec.initiator.role,
            metadata: {
              reference: completed.reference,
              type: spec.type,
              amount: spec.amount,
              currency: spec.currency,
              fromWalletId: spec.from.walletId.toString(),
              toWalletId: spec.to.walletId.toString(),
              simulated: completed.simulated,
            },
          },
          session,
        );
        const stored: StoredResponse = {
          statusCode: 201,
          body: { success: true, data: toTransactionDto(completed, spec.viewerWalletId, spec.viewerIsAdmin) },
        };
        await idempotencyService.finalize(spec.claim, 'COMPLETED', stored, session, completed._id);
        return stored;
      },
      // Hot wallets see legitimate write conflicts under load: allow a generous retry budget.
      { label: spec.label, maxAttempts: 25 },
    );

    spec.claim.finalized = true;
    metrics.moneyMovementsTotal.inc({ type: spec.type, status: 'COMPLETED' });
    metrics.moneyVolumeMinorTotal.inc({ type: spec.type, currency: spec.currency }, spec.amount);
    notifyOutbox();
    return response;
  } catch (err) {
    if (err instanceof BusinessRuleError) {
      await failMovement(spec, processing, err);
      notifyOutbox();
      throw err;
    }
    await idempotencyService.release(spec.claim);
    if (isTransientTransactionError(err)) {
      logger.error({ err, label: spec.label }, 'Money movement exhausted transient retries');
      throw new AppError('TRANSACTION_FAILED', 'The transaction could not be completed due to high contention. Retry with the same Idempotency-Key.');
    }
    if (!isAppError(err)) logger.error({ err, label: spec.label, transactionId: processing._id.toString() }, 'Money movement failed');
    throw err;
  }
}
