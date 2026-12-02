import mongoose, { type ClientSession } from 'mongoose';
import { logger } from '../logger/logger';
import { metrics } from '../metrics/metrics';
import { backoffMs, sleep } from '../../shared/utils/time';

export interface TransactionOptions {
  /** Metric / log label, e.g. "transfer.execute". */
  label: string;
  /** Total attempts for TransientTransactionError (write conflicts, elections). */
  maxAttempts?: number;
}

const hasLabel = (err: unknown, label: string): boolean =>
  typeof err === 'object' &&
  err !== null &&
  typeof (err as { hasErrorLabel?: unknown }).hasErrorLabel === 'function' &&
  (err as { hasErrorLabel: (l: string) => boolean }).hasErrorLabel(label);

/** WriteConflict (112) is always transient; the label normally accompanies it. */
export const isTransientTransactionError = (err: unknown): boolean =>
  hasLabel(err, 'TransientTransactionError') || (err as { code?: number })?.code === 112;

export const isDuplicateKeyError = (err: unknown): boolean => (err as { code?: number })?.code === 11000;

async function commitWithRetry(session: ClientSession, label: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await session.commitTransaction();
      return;
    } catch (err) {
      // The commit may or may not have applied. Retrying commit is safe (it is idempotent
      // for the same transaction number) — the driver guarantees exactly-once commit.
      if (hasLabel(err, 'UnknownTransactionCommitResult') && attempt < 5) {
        logger.warn({ err, label, attempt }, 'Unknown commit result, retrying commit');
        await sleep(backoffMs(attempt));
        continue;
      }
      throw err;
    }
  }
}

/**
 * Runs `fn` inside a MongoDB multi-document ACID transaction.
 *
 * - snapshot read concern: every read in the transaction sees one consistent point in time
 * - majority write concern: a committed transaction survives primary failover
 * - TransientTransactionError (e.g. WriteConflict when two transfers touch the same wallet)
 *   aborts and re-runs the WHOLE callback with jittered backoff. The callback must
 *   therefore have no side effects outside the database session.
 * - Business errors (AppError) abort immediately and propagate — no retry.
 */
export async function runInTransaction<T>(
  fn: (session: ClientSession) => Promise<T>,
  { label, maxAttempts = 8 }: TransactionOptions,
): Promise<T> {
  const session = await mongoose.startSession();
  try {
    for (let attempt = 1; ; attempt++) {
      session.startTransaction({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
      });
      try {
        const result = await fn(session);
        await commitWithRetry(session, label);
        metrics.dbTransactionsTotal.inc({ label, outcome: 'committed' });
        return result;
      } catch (err) {
        if (session.inTransaction()) {
          await session.abortTransaction().catch((abortErr) => logger.warn({ abortErr, label }, 'abort failed'));
        }
        if (isTransientTransactionError(err) && attempt < maxAttempts) {
          metrics.dbTransactionRetriesTotal.inc({ label });
          logger.debug({ label, attempt, code: (err as { code?: number }).code }, 'Transient transaction error — retrying');
          await sleep(backoffMs(attempt, 20, 500));
          continue;
        }
        metrics.dbTransactionsTotal.inc({ label, outcome: isTransientTransactionError(err) ? 'exhausted' : 'aborted' });
        throw err;
      }
    }
  } finally {
    await session.endSession();
  }
}
