import type { AnyBulkWriteOperation, QueryFilter } from 'mongoose';
import { env } from '../../config/env';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { uuid } from '../../shared/utils/crypto';
import { addDays, addMs, addSeconds } from '../../shared/utils/time';
import type { EventBus } from '../events/event-bus';
import type { EventEnvelope } from '../events/event-types';
import { OutboxEventModel, type OutboxEventDoc } from './outbox.model';
import { onOutboxNotify } from './outbox.writer';

/** Exponential backoff for failed publishes: 2s, 4s, 8s … capped at 5 minutes. */
export const retryDelayMs = (attempts: number) => Math.min(300_000, 1_000 * 2 ** attempts);

/**
 * Broker connectivity problems are not the event's fault: they are retried indefinitely and
 * never count towards dead-lettering, so a long outage can never turn events into FAILED.
 * Only message-specific errors (e.g. oversize, serialisation) consume attempts.
 */
export const isTransientPublishError = (err: unknown): boolean => {
  const e = err as { retriable?: boolean; name?: string; message?: string } | null;
  if (e?.retriable === true) return true;
  return /Connection|NumberOfRetriesExceeded|RequestTimeout|BrokerNotFound|LeaderNotAvailable|NotLeader|not connected|ECONNREFUSED|ETIMEDOUT/i.test(
    `${e?.name ?? ''} ${e?.message ?? ''}`,
  );
};

const TRANSIENT_RETRY_MS = 5_000;

const claimableFilter = (now: Date): QueryFilter<OutboxEventDoc> => ({
  $or: [
    { status: 'PENDING' as const, availableAt: { $lte: now } },
    // A worker crashed mid-batch: its lease expired, so the events are claimable again.
    { status: 'PROCESSING' as const, lockedUntil: { $lt: now } },
  ],
});

/**
 * Relays committed outbox events to the event bus.
 *  claim  → select due candidates, then conditional updateMany stamping a unique lockToken;
 *           only documents still claimable are taken, so N workers never double-claim
 *  publish → one batch to the bus
 *  mark   → PUBLISHED (+TTL); on failure → attempts++, lastError, backoff, or FAILED at max
 * Publishing then crashing before "mark" re-publishes later: at-least-once, deduplicated by
 * consumers via eventId.
 */
export class OutboxWorker {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;
  private rerun = false;
  private stopped = true;
  private unsubscribe: (() => void) | null = null;
  readonly workerId = uuid();

  constructor(
    private readonly bus: EventBus,
    private readonly opts = {
      pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
      batchSize: env.OUTBOX_BATCH_SIZE,
      maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
      leaseSeconds: env.OUTBOX_LEASE_SECONDS,
    },
  ) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = onOutboxNotify(() => this.trigger());
    const loop = async () => {
      if (this.stopped) return;
      await this.trigger();
      if (!this.stopped) this.timer = setTimeout(loop, this.opts.pollIntervalMs);
    };
    this.timer = setTimeout(loop, 0);
    logger.info({ workerId: this.workerId }, 'Outbox worker started');
  }

  /** Runs a cycle now (coalesces concurrent triggers into one follow-up run). */
  async trigger(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return;
    }
    do {
      this.rerun = false;
      this.running = this.drain();
      try {
        await this.running;
      } finally {
        this.running = null;
      }
    } while (this.rerun && !this.stopped);
  }

  /** Processes batches until nothing is due. Returns the number of events handled. */
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.runOnce();
      total += n;
      if (n < this.opts.batchSize) return total;
    }
  }

  async runOnce(): Promise<number> {
    // Don't claim (and churn attempts) while the transport is known to be down.
    if (!this.bus.isReady()) return 0;
    let claimed: OutboxEventDoc[];
    const lockToken = uuid();
    try {
      const now = new Date();
      const candidates = await OutboxEventModel.find(claimableFilter(now)).sort({ createdAt: 1 }).limit(this.opts.batchSize).select('_id').lean();
      if (candidates.length === 0) return 0;
      await OutboxEventModel.updateMany(
        { _id: { $in: candidates.map((c) => c._id) }, ...claimableFilter(now) },
        { $set: { status: 'PROCESSING', lockToken, lockedUntil: addSeconds(now, this.opts.leaseSeconds) } },
      );
      claimed = await OutboxEventModel.find({ lockToken }).sort({ createdAt: 1 }).lean<OutboxEventDoc[]>();
      if (claimed.length === 0) return 0;
    } catch (err) {
      logger.error({ err }, 'Outbox claim failed');
      return 0;
    }

    try {
      await this.bus.publish(
        claimed.map((e) => ({ topic: e.topic, key: e.partitionKey, event: e.payload as unknown as EventEnvelope })),
      );
      const now = new Date();
      await OutboxEventModel.updateMany(
        { _id: { $in: claimed.map((e) => e._id) }, lockToken },
        { $set: { status: 'PUBLISHED', publishedAt: now, expireAt: addDays(now, 7), lockToken: null, lockedUntil: null } },
      );
      for (const e of claimed) metrics.outboxPublishedTotal.inc({ event_type: e.eventType });
      logger.debug({ count: claimed.length }, 'Outbox batch published');
    } catch (err) {
      metrics.outboxPublishFailuresTotal.inc();
      const message = (err as Error)?.message ?? String(err);
      const transient = isTransientPublishError(err);
      logger.warn({ err: message, transient, count: claimed.length }, 'Outbox publish failed — will retry with backoff');
      const now = new Date();
      const ops: AnyBulkWriteOperation<OutboxEventDoc>[] = claimed.map((e) => {
        const attempts = transient ? e.attempts : e.attempts + 1;
        const dead = !transient && attempts >= this.opts.maxAttempts;
        return {
          updateOne: {
            filter: { _id: e._id, lockToken },
            update: {
              $set: {
                status: dead ? 'FAILED' : 'PENDING',
                attempts,
                lastError: message.slice(0, 1000),
                availableAt: addMs(now, transient ? TRANSIENT_RETRY_MS : retryDelayMs(attempts)),
                lockToken: null,
                lockedUntil: null,
              },
            },
          },
        };
      });
      await OutboxEventModel.bulkWrite(ops).catch((e) => logger.error({ err: e }, 'Failed to record outbox failure'));
      const dead = transient ? 0 : claimed.filter((e) => e.attempts + 1 >= this.opts.maxAttempts).length;
      if (dead) logger.error({ dead }, 'Outbox events moved to FAILED after max attempts — operator action required');
      return 0;
    }
    return claimed.length;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    if (this.timer) clearTimeout(this.timer);
    if (this.running) await this.running.catch(() => undefined);
    logger.info({ workerId: this.workerId }, 'Outbox worker stopped');
  }
}
