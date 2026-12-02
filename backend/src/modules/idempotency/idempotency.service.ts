import { Types, type ClientSession } from 'mongoose';
import { env } from '../../config/env';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { isDuplicateKeyError } from '../../infrastructure/database/transaction';
import { AppError } from '../../shared/errors/app-error';
import { canonicalJson, sha256Hex, uuid } from '../../shared/utils/crypto';
import { addHours, addSeconds } from '../../shared/utils/time';
import { IdempotencyRecordModel, type IdempotencyRecordDoc, type StoredResponse } from './idempotency.model';

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export interface IdempotencyClaim {
  recordId: Types.ObjectId;
  userId: string;
  key: string;
  lockToken: string;
  /** Present when resuming after a crash: continue with the SAME transaction document. */
  transactionId: Types.ObjectId | null;
  resumed: boolean;
  /** Set once the record reached a terminal state (or its lease was released). */
  finalized?: boolean;
}

export type ClaimOutcome = { kind: 'claimed'; claim: IdempotencyClaim } | { kind: 'replay'; response: StoredResponse };

export const fingerprint = (operation: string, payload: unknown) => sha256Hex(`${operation}:${canonicalJson(payload)}`);

const lease = () => addSeconds(new Date(), env.IDEMPOTENCY_LOCK_SECONDS);

/**
 * Idempotency for money-moving endpoints, persisted in MongoDB (never only in Redis).
 *
 *   same key + same payload, finished      → replay the stored response
 *   same key + different payload           → 422 IDEMPOTENCY_KEY_CONFLICT
 *   same key, still running (live lease)   → 409 DUPLICATE_REQUEST
 *   same key, running but lease expired    → take over (crash recovery) and resume
 */
export const idempotencyService = {
  async claim(params: { userId: string; key: string; operation: string; payload: unknown }): Promise<ClaimOutcome> {
    if (!IDEMPOTENCY_KEY_PATTERN.test(params.key)) {
      throw new AppError('IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key must be 8–128 characters of [A-Za-z0-9_-]');
    }
    const requestFingerprint = fingerprint(params.operation, params.payload);
    const userId = new Types.ObjectId(params.userId);

    for (let attempt = 0; attempt < 3; attempt++) {
      const lockToken = uuid();
      try {
        const [doc] = await IdempotencyRecordModel.create([
          {
            userId,
            key: params.key,
            operation: params.operation,
            requestFingerprint,
            status: 'IN_PROGRESS',
            lockToken,
            lockedUntil: lease(),
            expiresAt: addHours(new Date(), env.IDEMPOTENCY_TTL_HOURS),
          },
        ]);
        metrics.idempotencyTotal.inc({ outcome: 'claimed' });
        return {
          kind: 'claimed',
          claim: { recordId: doc!._id, userId: params.userId, key: params.key, lockToken, transactionId: null, resumed: false },
        };
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
      }

      const existing = await IdempotencyRecordModel.findOne({ userId, key: params.key }).lean<IdempotencyRecordDoc>();
      if (!existing) continue; // expired between insert and read — try again

      if (existing.requestFingerprint !== requestFingerprint || existing.operation !== params.operation) {
        metrics.idempotencyTotal.inc({ outcome: 'conflict' });
        throw new AppError('IDEMPOTENCY_KEY_CONFLICT', 'This Idempotency-Key was already used with a different request payload');
      }
      if (existing.status !== 'IN_PROGRESS') {
        metrics.idempotencyTotal.inc({ outcome: 'replayed' });
        return { kind: 'replay', response: { statusCode: existing.responseStatusCode!, body: existing.responseBody! } };
      }
      if (existing.lockedUntil > new Date()) {
        metrics.idempotencyTotal.inc({ outcome: 'in_flight' });
        throw new AppError('DUPLICATE_REQUEST', 'A request with this Idempotency-Key is already being processed. Retry shortly.');
      }
      // Lease expired: the original request crashed or timed out. Take over atomically.
      const newToken = uuid();
      const taken = await IdempotencyRecordModel.findOneAndUpdate(
        { _id: existing._id, status: 'IN_PROGRESS', lockedUntil: { $lte: new Date() } },
        { $set: { lockToken: newToken, lockedUntil: lease() }, $inc: { attempts: 1 } },
        { returnDocument: 'after', lean: true },
      );
      if (taken) {
        metrics.idempotencyTotal.inc({ outcome: 'taken_over' });
        logger.warn({ key: params.key, attempts: taken.attempts }, 'Idempotency lease taken over after expiry');
        return {
          kind: 'claimed',
          claim: {
            recordId: taken._id,
            userId: params.userId,
            key: params.key,
            lockToken: newToken,
            transactionId: taken.transactionId ?? null,
            resumed: true,
          },
        };
      }
      // Someone else took it over or finished in between — loop and re-evaluate.
    }
    throw new AppError('DUPLICATE_REQUEST', 'Could not acquire the idempotency key. Retry shortly.');
  },

  /** Links the in-flight request to its transaction so a takeover resumes the same document. */
  async attachTransaction(claim: IdempotencyClaim, transactionId: Types.ObjectId): Promise<void> {
    const res = await IdempotencyRecordModel.updateOne(
      { _id: claim.recordId, lockToken: claim.lockToken, status: 'IN_PROGRESS' },
      { $set: { transactionId, lockedUntil: lease() } },
    );
    if (res.matchedCount === 0) throw new AppError('DUPLICATE_REQUEST', 'Idempotency lease was lost');
    claim.transactionId = transactionId;
  },

  /**
   * Stores the final response. Called INSIDE the money-moving MongoDB transaction and fenced
   * on lockToken: if this request lost its lease, the update matches nothing and the whole
   * transaction aborts — exactly-once is preserved even across lease expiry.
   */
  async finalize(
    claim: IdempotencyClaim,
    status: 'COMPLETED' | 'FAILED',
    response: StoredResponse,
    session?: ClientSession,
    transactionId?: Types.ObjectId | null,
  ): Promise<void> {
    const res = await IdempotencyRecordModel.updateOne(
      { _id: claim.recordId, lockToken: claim.lockToken, status: 'IN_PROGRESS' },
      {
        $set: {
          status,
          responseStatusCode: response.statusCode,
          responseBody: response.body,
          ...(transactionId !== undefined ? { transactionId } : {}),
        },
      },
      { session },
    );
    if (res.matchedCount === 0) {
      throw new AppError('DUPLICATE_REQUEST', 'Idempotency lease was lost; the request will be resolved by its new owner');
    }
  },

  /** Releases the lease after an infrastructure error so an immediate client retry can resume. */
  async release(claim: IdempotencyClaim): Promise<void> {
    claim.finalized = true;
    await IdempotencyRecordModel.updateOne(
      { _id: claim.recordId, lockToken: claim.lockToken, status: 'IN_PROGRESS' },
      { $set: { lockedUntil: new Date(0) } },
    ).catch((err) => logger.error({ err }, 'Failed to release idempotency lease'));
  },

  /** Maintenance: TTL removes expired records; this reports stuck ones for observability. */
  countStuck: () =>
    IdempotencyRecordModel.countDocuments({ status: 'IN_PROGRESS', lockedUntil: { $lt: addSeconds(new Date(), -300) } }),

  async purgeExpired(): Promise<number> {
    const res = await IdempotencyRecordModel.deleteMany({ expiresAt: { $lt: new Date() } });
    return res.deletedCount;
  },
};
