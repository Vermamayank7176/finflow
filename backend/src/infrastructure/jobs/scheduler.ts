import os from 'node:os';
import { logger } from '../logger/logger';
import { metrics } from '../metrics/metrics';
import { runWithContext } from '../../shared/context/request-context';
import { uuid } from '../../shared/utils/crypto';
import { addMs } from '../../shared/utils/time';
import { JobLockModel } from './job-lock.model';

export interface JobDefinition {
  name: string;
  /** Desired cluster-wide period between runs. */
  intervalMs: number;
  /** Lease length; renewed by a heartbeat while the job runs. */
  leaseMs: number;
  run: () => Promise<Record<string, unknown> | void>;
}

/**
 * Distributed job scheduler using MongoDB lease locks (no extra infrastructure, and no
 * reliance on Redis for correctness). Every instance polls; a job runs only if it is DUE
 * (nextRunAt ≤ now) AND not leased by a live owner. Acquisition is one atomic upsert:
 * the unique _id makes concurrent acquirers lose with E11000.
 */
export class JobScheduler {
  private readonly owner = `${os.hostname()}:${process.pid}:${uuid().slice(0, 8)}`;
  private readonly jobs: JobDefinition[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private stopped = false;

  register(job: JobDefinition): this {
    this.jobs.push(job);
    return this;
  }

  start(): void {
    for (const job of this.jobs) {
      const poll = Math.min(job.intervalMs, 30_000);
      const tick = async () => {
        if (this.stopped) return;
        const p = this.tryRun(job).catch((err) => logger.error({ err, job: job.name }, 'job tick failed'));
        this.inFlight.add(p);
        await p;
        this.inFlight.delete(p);
        if (!this.stopped) this.timers.set(job.name, setTimeout(tick, poll));
      };
      // Small random initial delay spreads instances out.
      this.timers.set(job.name, setTimeout(tick, 1_000 + Math.floor(Math.random() * 2_000)));
    }
    logger.info({ owner: this.owner, jobs: this.jobs.map((j) => j.name) }, 'Job scheduler started');
  }

  /** Returns true if this instance ran the job. */
  async tryRun(job: JobDefinition, force = false): Promise<boolean> {
    const now = new Date();
    let acquired;
    try {
      acquired = await JobLockModel.findOneAndUpdate(
        {
          _id: job.name,
          $and: [
            { $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
            ...(force ? [] : [{ $or: [{ nextRunAt: null }, { nextRunAt: { $lte: now } }] }]),
          ],
        },
        { $set: { owner: this.owner, lockedUntil: addMs(now, job.leaseMs), lastStartedAt: now } },
        { upsert: true, returnDocument: 'after', lean: true },
      );
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false; // held by another instance, or not due
      throw err;
    }
    if (!acquired || acquired.owner !== this.owner) return false;

    const heartbeat = setInterval(() => {
      void JobLockModel.updateOne({ _id: job.name, owner: this.owner }, { $set: { lockedUntil: addMs(new Date(), job.leaseMs) } }).catch(() => undefined);
    }, Math.max(1_000, Math.floor(job.leaseMs / 3)));

    const started = Date.now();
    try {
      const result = await runWithContext({ requestId: uuid(), correlationId: `job:${job.name}:${started}` }, job.run);
      await JobLockModel.updateOne(
        { _id: job.name, owner: this.owner },
        {
          $set: {
            lockedUntil: null,
            lastFinishedAt: new Date(),
            lastStatus: 'SUCCESS',
            lastError: null,
            lastDurationMs: Date.now() - started,
            lastResult: result ?? null,
            nextRunAt: addMs(new Date(started), job.intervalMs),
          },
          $inc: { runs: 1 },
        },
      );
      metrics.jobRunsTotal.inc({ job: job.name, outcome: 'success' });
      logger.info({ job: job.name, durationMs: Date.now() - started, result }, 'job completed');
    } catch (err) {
      await JobLockModel.updateOne(
        { _id: job.name, owner: this.owner },
        {
          $set: {
            lockedUntil: null,
            lastFinishedAt: new Date(),
            lastStatus: 'FAILED',
            lastError: (err as Error).message?.slice(0, 1000),
            lastDurationMs: Date.now() - started,
            nextRunAt: addMs(new Date(), Math.min(job.intervalMs, 60_000)),
          },
          $inc: { runs: 1 },
        },
      );
      metrics.jobRunsTotal.inc({ job: job.name, outcome: 'failure' });
      logger.error({ err, job: job.name }, 'job failed');
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  }

  /** Runs a registered job immediately (still lease-protected), e.g. from an admin action. */
  runNow(name: string): Promise<boolean> {
    const job = this.jobs.find((j) => j.name === name);
    if (!job) throw new Error(`Unknown job ${name}`);
    return this.tryRun(job, true);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    await Promise.allSettled([...this.inFlight]);
    logger.info('Job scheduler stopped');
  }
}

export const listJobStatus = async () =>
  (await JobLockModel.find().sort({ _id: 1 }).lean()).map((j) => ({
    name: j._id,
    running: !!(j.lockedUntil && j.lockedUntil > new Date()),
    owner: j.owner,
    lastStatus: j.lastStatus ?? null,
    lastStartedAt: j.lastStartedAt ?? null,
    lastFinishedAt: j.lastFinishedAt ?? null,
    lastDurationMs: j.lastDurationMs ?? null,
    lastError: j.lastError ?? null,
    lastResult: j.lastResult ?? null,
    nextRunAt: j.nextRunAt,
    runs: j.runs,
  }));
