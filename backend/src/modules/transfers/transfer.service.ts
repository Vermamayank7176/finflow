import { env } from '../../config/env';
import { AppError, BusinessRuleError, NotFoundError, isAppError } from '../../shared/errors/app-error';
import { formatMinor } from '../../shared/utils/money';
import { addDays } from '../../shared/utils/time';
import { buildEvent } from '../events/event-types';
import { idempotencyService, type IdempotencyClaim, type StoredResponse } from '../idempotency';
import { limitsService } from '../risk/limits.service';
import { transactionRepository } from '../transactions/transaction.repository';
import type { TransactionDoc } from '../transactions/transaction.model';
import { userRepository } from '../users/user.repository';
import type { UserDoc } from '../users/user.model';
import { walletRepository } from '../wallets/wallet.repository';
import type { WalletDoc } from '../wallets/wallet.model';
import { executeMovement, type Party } from './money-movement.engine';

export const SIMULATED_BANK_NAME = 'FinFlow Simulated Bank';
export const REFUND_WINDOW_DAYS = 30;

export interface Actor {
  userId: string;
  role: 'USER' | 'ADMIN';
}

export interface MovementOutcome {
  response: StoredResponse;
  replayed: boolean;
}

/**
 * Claims the Idempotency-Key, runs the operation, and stores deterministic client errors
 * (e.g. RECIPIENT_NOT_FOUND) so that retries replay them instead of re-executing.
 */
async function withIdempotency(
  params: { userId: string; key: string; operation: string; payload: unknown },
  run: (claim: IdempotencyClaim) => Promise<StoredResponse>,
): Promise<MovementOutcome> {
  const outcome = await idempotencyService.claim(params);
  if (outcome.kind === 'replay') return { response: outcome.response, replayed: true };
  const { claim } = outcome;
  try {
    return { response: await run(claim), replayed: false };
  } catch (err) {
    if (!claim.finalized) {
      if (isAppError(err) && err.statusCode < 500 && err.code !== 'DUPLICATE_REQUEST') {
        await idempotencyService
          .finalize(claim, 'FAILED', { statusCode: err.statusCode, body: { success: false, error: err.toJSON() } })
          .catch(() => undefined);
      } else {
        await idempotencyService.release(claim);
      }
    }
    throw err;
  }
}

const userParty = (wallet: WalletDoc, user: UserDoc): Party => ({ walletId: wallet._id, userId: user._id, name: user.fullName, system: false });

async function systemParty(currency: string): Promise<Party> {
  const wallet = (await walletRepository.findSystemWallet(currency)) ?? (await walletRepository.ensureSystemWallet(currency));
  return { walletId: wallet._id, userId: null, name: SIMULATED_BANK_NAME, system: true };
}

async function requireOwnWallet(userId: string) {
  const [user, wallet] = await Promise.all([userRepository.findById(userId), walletRepository.findByUserId(userId)]);
  if (!user) throw new AppError('UNAUTHORIZED', 'Account not found');
  if (!wallet) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
  return { user, wallet };
}

const currencyCheck = (requested: string, ...wallets: WalletDoc[]) => () => {
  for (const w of wallets) {
    if (w.currency !== requested) {
      throw new BusinessRuleError('CURRENCY_MISMATCH', `Wallet currency is ${w.currency}, but the request is in ${requested}`);
    }
  }
};

export interface TransferInput {
  recipientEmail?: string;
  recipientWalletId?: string;
  amount: number;
  currency: string;
  description: string;
}

export const transferService = {
  /** Wallet-to-wallet transfer between two users. */
  createTransfer(actor: Actor, input: TransferInput, idempotencyKey: string): Promise<MovementOutcome> {
    return withIdempotency(
      { userId: actor.userId, key: idempotencyKey, operation: 'transfer.create', payload: input },
      async (claim) => {
        const { user: sender, wallet: senderWallet } = await requireOwnWallet(actor.userId);

        const recipientWallet = input.recipientWalletId
          ? await walletRepository.findById(input.recipientWalletId)
          : await userRepository.findByEmail(input.recipientEmail!).then((u) => (u ? walletRepository.findByUserId(u._id) : null));
        if (!recipientWallet || recipientWallet.type !== 'USER' || !recipientWallet.userId) {
          throw new NotFoundError('RECIPIENT_NOT_FOUND', 'Recipient not found');
        }
        if (recipientWallet._id.equals(senderWallet._id)) {
          throw new AppError('SELF_TRANSFER_NOT_ALLOWED', 'You cannot send money to yourself');
        }
        const recipient = await userRepository.findById(recipientWallet.userId);
        if (!recipient) throw new NotFoundError('RECIPIENT_NOT_FOUND', 'Recipient not found');

        const limits = await limitsService.effectiveFor(sender);
        const from = userParty(senderWallet, sender);
        const to = userParty(recipientWallet, recipient);

        return executeMovement({
          label: 'transfer',
          type: 'TRANSFER',
          amount: input.amount,
          currency: input.currency,
          description: input.description,
          from,
          to,
          initiator: actor,
          claim,
          idempotencyKey,
          viewerWalletId: senderWallet._id.toString(),
          viewerIsAdmin: false,
          limits,
          preChecks: () => {
            if (recipient.status !== 'ACTIVE') {
              throw new BusinessRuleError('RECIPIENT_UNAVAILABLE', 'The recipient cannot receive funds at the moment');
            }
            currencyCheck(input.currency, senderWallet, recipientWallet)();
          },
          completedEvents: (tx) => [
            buildEvent('TRANSFER_COMPLETED', { type: 'transaction', id: tx._id.toString() }, {
              transactionId: tx._id.toString(),
              reference: tx.reference,
              amount: tx.amount,
              currency: tx.currency,
              description: tx.description,
              fromWalletId: tx.fromWalletId.toString(),
              toWalletId: tx.toWalletId.toString(),
              fromUserId: sender._id.toString(),
              toUserId: recipient._id.toString(),
              senderName: sender.fullName,
              recipientName: recipient.fullName,
              completedAt: (tx.completedAt ?? new Date()).toISOString(),
            }),
          ],
          failedEvents: (tx, err) => [
            buildEvent('TRANSFER_FAILED', { type: 'transaction', id: tx._id.toString() }, {
              transactionId: tx._id.toString(),
              reference: tx.reference,
              amount: tx.amount,
              currency: tx.currency,
              description: tx.description,
              fromWalletId: tx.fromWalletId.toString(),
              toWalletId: tx.toWalletId.toString(),
              fromUserId: sender._id.toString(),
              toUserId: recipient._id.toString(),
              failureCode: err.code,
              failureReason: err.message,
            }),
          ],
          audit: { completed: 'TRANSFER_COMPLETED', failed: 'TRANSFER_FAILED' },
        });
      },
    );
  },

  /**
   * SIMULATED deposit. Users may self-fund only when SIMULATION_SELF_DEPOSIT_ENABLED (demo
   * environments) and within a per-request cap; admins may fund any user wallet.
   */
  deposit(
    actor: Actor,
    input: { amount: number; currency: string; description: string },
    idempotencyKey: string,
    targetWalletId?: string,
  ): Promise<MovementOutcome> {
    return withIdempotency(
      { userId: actor.userId, key: idempotencyKey, operation: 'deposit.simulate', payload: { ...input, targetWalletId: targetWalletId ?? null } },
      async (claim) => {
        let wallet: WalletDoc | null;
        if (actor.role === 'ADMIN' && targetWalletId) {
          wallet = await walletRepository.findById(targetWalletId);
        } else {
          if (!env.SIMULATION_SELF_DEPOSIT_ENABLED) {
            throw new AppError('SIMULATION_NOT_ALLOWED', 'Self-service simulated deposits are disabled in this environment');
          }
          if (input.amount > env.SIMULATION_MAX_SELF_DEPOSIT_MINOR) {
            throw new AppError('INVALID_AMOUNT', `Simulated self-deposits are capped at ${formatMinor(env.SIMULATION_MAX_SELF_DEPOSIT_MINOR, input.currency)} per request`);
          }
          wallet = await walletRepository.findByUserId(actor.userId);
        }
        if (!wallet || wallet.type !== 'USER' || !wallet.userId) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet not found');
        const owner = await userRepository.findById(wallet.userId);
        if (!owner) throw new NotFoundError('WALLET_NOT_FOUND', 'Wallet owner not found');
        if (!env.SUPPORTED_CURRENCIES.includes(input.currency)) throw new AppError('INVALID_CURRENCY', 'Unsupported currency');

        const to = userParty(wallet, owner);
        return executeMovement({
          label: 'deposit',
          type: 'DEPOSIT_SIMULATION',
          amount: input.amount,
          currency: input.currency,
          description: input.description || 'Simulated deposit',
          from: await systemParty(input.currency),
          to,
          initiator: actor,
          claim,
          idempotencyKey,
          viewerWalletId: actor.role === 'ADMIN' ? null : wallet._id.toString(),
          viewerIsAdmin: actor.role === 'ADMIN',
          metadata: { channel: actor.role === 'ADMIN' ? 'ADMIN_CONSOLE' : 'SELF_SERVICE_DEMO' },
          preChecks: currencyCheck(input.currency, wallet),
          completedEvents: (tx) => [
            buildEvent('DEPOSIT_COMPLETED', { type: 'transaction', id: tx._id.toString() }, {
              transactionId: tx._id.toString(),
              reference: tx.reference,
              amount: tx.amount,
              currency: tx.currency,
              description: tx.description,
              walletId: wallet!._id.toString(),
              userId: owner._id.toString(),
              initiatedByRole: actor.role,
            }),
          ],
          audit: { completed: 'DEPOSIT_SIMULATED', failed: 'DEPOSIT_SIMULATED' },
        });
      },
    );
  },

  /** SIMULATED withdrawal to the simulated outside world. Subject to limits and daily usage. */
  withdraw(actor: Actor, input: { amount: number; currency: string; description: string }, idempotencyKey: string): Promise<MovementOutcome> {
    return withIdempotency(
      { userId: actor.userId, key: idempotencyKey, operation: 'withdrawal.simulate', payload: input },
      async (claim) => {
        const { user, wallet } = await requireOwnWallet(actor.userId);
        if (!env.SUPPORTED_CURRENCIES.includes(input.currency)) throw new AppError('INVALID_CURRENCY', 'Unsupported currency');
        return executeMovement({
          label: 'withdrawal',
          type: 'WITHDRAWAL_SIMULATION',
          amount: input.amount,
          currency: input.currency,
          description: input.description || 'Simulated withdrawal',
          from: userParty(wallet, user),
          to: await systemParty(input.currency),
          initiator: actor,
          claim,
          idempotencyKey,
          viewerWalletId: wallet._id.toString(),
          viewerIsAdmin: false,
          limits: await limitsService.effectiveFor(user),
          preChecks: currencyCheck(input.currency, wallet),
          completedEvents: (tx) => [
            buildEvent('WITHDRAWAL_COMPLETED', { type: 'transaction', id: tx._id.toString() }, {
              transactionId: tx._id.toString(),
              reference: tx.reference,
              amount: tx.amount,
              currency: tx.currency,
              description: tx.description,
              walletId: wallet._id.toString(),
              userId: user._id.toString(),
            }),
          ],
          audit: { completed: 'WITHDRAWAL_SIMULATED', failed: 'WITHDRAWAL_SIMULATED' },
        });
      },
    );
  },

  /**
   * SIMULATED refund of a completed transfer: a NEW compensating transaction moves the
   * amount back (recipient → original sender). The original transaction and its ledger
   * entries are never modified; it only gains a pointer to its refund. Only the original
   * recipient (or an admin) may refund; at most once (conditional update + unique index).
   */
  refund(actor: Actor, originalId: string, input: { reason?: string }, idempotencyKey: string): Promise<MovementOutcome> {
    return withIdempotency(
      { userId: actor.userId, key: idempotencyKey, operation: 'refund.simulate', payload: { originalId, ...input } },
      async (claim) => {
        const original = await transactionRepository.findById(originalId);
        let viewerWalletId: string | null = null;
        if (actor.role !== 'ADMIN') {
          const wallet = await walletRepository.findByUserId(actor.userId);
          const isParticipant = !!(wallet && original && original.participantWalletIds.some((w) => w.equals(wallet._id)));
          if (!original || !isParticipant) throw new NotFoundError('TRANSACTION_NOT_FOUND', 'Transaction not found');
          if (!original.toUserId || original.toUserId.toString() !== actor.userId) {
            throw new AppError('REFUND_NOT_ALLOWED', 'Only the recipient of a transfer can refund it');
          }
          viewerWalletId = wallet!._id.toString();
        }
        if (!original) throw new NotFoundError('TRANSACTION_NOT_FOUND', 'Transaction not found');
        assertRefundable(original);

        const [refunder, beneficiary] = await Promise.all([
          userRepository.findById(original.toUserId!),
          userRepository.findById(original.fromUserId!),
        ]);
        if (!refunder || !beneficiary) throw new AppError('REFUND_NOT_ALLOWED', 'Transfer participants no longer exist');

        const description = `Refund of ${original.reference}${input.reason ? `: ${input.reason}` : ''}`.slice(0, 140);
        return executeMovement({
          label: 'refund',
          type: 'REFUND_SIMULATION',
          amount: original.amount,
          currency: original.currency,
          description,
          from: { walletId: original.toWalletId, userId: refunder._id, name: refunder.fullName, system: false },
          to: { walletId: original.fromWalletId, userId: beneficiary._id, name: beneficiary.fullName, system: false },
          initiator: actor,
          claim,
          idempotencyKey,
          viewerWalletId,
          viewerIsAdmin: actor.role === 'ADMIN',
          relatedTransactionId: original._id,
          metadata: { originalReference: original.reference, reason: input.reason ?? null },
          beforeComplete: async (refundTx, session) => {
            const marked = await transactionRepository.markRefunded(original._id, refundTx._id, session);
            if (!marked) throw new BusinessRuleError('ALREADY_REFUNDED', 'This transfer has already been refunded');
          },
          completedEvents: (tx) => [
            buildEvent('REFUND_COMPLETED', { type: 'transaction', id: tx._id.toString() }, {
              transactionId: tx._id.toString(),
              reference: tx.reference,
              amount: tx.amount,
              currency: tx.currency,
              description: tx.description,
              originalTransactionId: original._id.toString(),
              originalReference: original.reference,
              refundedToUserId: beneficiary._id.toString(),
              refundedByUserId: refunder._id.toString(),
              refundedFromWalletId: original.toWalletId.toString(),
              refundedToWalletId: original.fromWalletId.toString(),
              initiatedByRole: actor.role,
            }),
          ],
          audit: { completed: 'REFUND_SIMULATED', failed: 'REFUND_SIMULATED' },
        });
      },
    );
  },
};

export function assertRefundable(original: TransactionDoc): void {
  if (original.type !== 'TRANSFER') throw new AppError('REFUND_NOT_ALLOWED', 'Only transfers can be refunded');
  if (original.status !== 'COMPLETED') throw new AppError('REFUND_NOT_ALLOWED', 'Only completed transfers can be refunded');
  if (original.refundTransactionId) throw new AppError('ALREADY_REFUNDED', 'This transfer has already been refunded');
  if (original.completedAt && addDays(new Date(original.completedAt), REFUND_WINDOW_DAYS) < new Date()) {
    throw new AppError('REFUND_NOT_ALLOWED', `Refunds are only possible within ${REFUND_WINDOW_DAYS} days`);
  }
}

export const isRefundableBy = (t: TransactionDoc, viewerUserId: string) => {
  try {
    assertRefundable(t);
    return t.toUserId?.toString() === viewerUserId;
  } catch {
    return false;
  }
};

