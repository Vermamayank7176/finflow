import { logger } from '../../infrastructure/logger/logger';
import { runInTransaction } from '../../infrastructure/database/transaction';
import { AppError } from '../../shared/errors/app-error';
import { addMinutes } from '../../shared/utils/time';
import { auditService } from '../audit';
import { IdempotencyRecordModel } from '../idempotency';
import { LedgerEntryModel } from '../ledger';
import { transactionRepository } from '../transactions/transaction.repository';

/**
 * Crash recovery. A request that died between creating its PROCESSING transaction and the
 * atomic phase leaves a PROCESSING record with NO ledger postings (the atomic phase is all
 * or nothing). Clients normally resume it by retrying with the same Idempotency-Key; if
 * nobody does, this job cancels it after N minutes and finalises the idempotency record —
 * only after verifying no money moved.
 */
export const recoveryService = {
  async cancelStaleTransactions(olderThanMinutes: number) {
    const now = new Date();
    const stale = await transactionRepository.findStaleProcessing(addMinutes(now, -olderThanMinutes), 200);
    let cancelled = 0;
    let skipped = 0;
    for (const tx of stale) {
      const record = await IdempotencyRecordModel.findOne({ transactionId: tx._id }).lean();
      if (record?.status === 'IN_PROGRESS' && record.lockedUntil > now) {
        skipped++; // a live request still owns it
        continue;
      }
      const error = new AppError('TRANSACTION_FAILED', 'The transaction was cancelled because it did not complete in time. No funds were moved.');
      const done = await runInTransaction(
        async (session) => {
          const postings = await LedgerEntryModel.countDocuments({ transactionId: tx._id }).session(session);
          if (postings > 0) {
            logger.error({ transactionId: tx._id.toString() }, 'PROCESSING transaction has ledger postings — left for reconciliation');
            return false;
          }
          const c = await transactionRepository.markCancelled(tx._id, error.message, session);
          if (!c) return false;
          if (record?.status === 'IN_PROGRESS') {
            await IdempotencyRecordModel.updateOne(
              { _id: record._id, status: 'IN_PROGRESS', lockToken: record.lockToken },
              { $set: { status: 'FAILED', responseStatusCode: error.statusCode, responseBody: { success: false, error: error.toJSON() } } },
              { session },
            );
          }
          await auditService.record(
            {
              action: 'TRANSACTION_CANCELLED_STALE',
              targetType: 'transaction',
              targetId: tx._id.toString(),
              actorId: null,
              actorRole: 'SYSTEM',
              metadata: { reference: tx.reference, type: tx.type, ageMinutes: Math.round((now.getTime() - new Date(tx.createdAt).getTime()) / 60_000) },
            },
            session,
          );
          return true;
        },
        { label: 'recovery.cancelStale' },
      );
      if (done) cancelled++;
      else skipped++;
    }
    return { scanned: stale.length, cancelled, skipped };
  },
};
