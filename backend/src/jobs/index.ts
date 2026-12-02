import { env } from '../config/env';
import { JobScheduler } from '../infrastructure/jobs/scheduler';
import { logger } from '../infrastructure/logger/logger';
import { emitToAdmins } from '../infrastructure/socket/socket-server';
import { addDays } from '../shared/utils/time';
import { sessionRepository } from '../modules/auth';
import { idempotencyService } from '../modules/idempotency';
import { outboxService } from '../modules/outbox';
import { RiskFlagModel, riskService } from '../modules/risk';
import { recoveryService } from '../modules/transfers';
import { reconciliationService } from '../modules/reconciliation';
import { dailySummaryService } from '../modules/analytics';

const MINUTE = 60_000;

let scheduler: JobScheduler | null = null;
export const getScheduler = () => scheduler;

/** Builds the scheduler with every background job. Each job is lease-locked cluster-wide. */
export function buildScheduler(): JobScheduler {
  return new JobScheduler()
    .register({
      name: 'reconciliation',
      intervalMs: env.RECONCILIATION_INTERVAL_MINUTES * MINUTE,
      leaseMs: 10 * MINUTE,
      run: async () => {
        const report = await reconciliationService.runFull('SCHEDULED');
        return { reportId: report.id, discrepancies: report.summary.discrepancyCount };
      },
    })
    .register({
      name: 'daily-summaries',
      intervalMs: 60 * MINUTE,
      leaseMs: 5 * MINUTE,
      run: () => dailySummaryService.materialize(2),
    })
    .register({
      name: 'stale-transaction-recovery',
      intervalMs: 5 * MINUTE,
      leaseMs: 2 * MINUTE,
      run: () => recoveryService.cancelStaleTransactions(env.STALE_TRANSACTION_MINUTES),
    })
    .register({
      name: 'session-cleanup',
      intervalMs: 6 * 60 * MINUTE,
      leaseMs: 5 * MINUTE,
      // Expired sessions vanish via the TTL index; revoked ones are kept 30 days for audit.
      run: async () => ({ purgedRevokedSessions: await sessionRepository.purgeRevokedBefore(addDays(new Date(), -30)) }),
    })
    .register({
      name: 'idempotency-maintenance',
      intervalMs: 60 * MINUTE,
      leaseMs: 5 * MINUTE,
      run: async () => {
        const purged = await idempotencyService.purgeExpired();
        const stuck = await idempotencyService.countStuck();
        if (stuck > 0) logger.warn({ stuck }, 'Idempotency records stuck IN_PROGRESS (awaiting client retry or stale recovery)');
        return { purged, stuck };
      },
    })
    .register({
      name: 'outbox-monitor',
      intervalMs: MINUTE,
      leaseMs: MINUTE,
      run: async () => {
        const stats = await outboxService.stats();
        if (stats.counts.FAILED > 0) logger.error({ failed: stats.counts.FAILED }, 'Outbox has dead events — requeue from the admin console');
        return stats;
      },
    })
    .register({
      name: 'risk-aggregation',
      intervalMs: 15 * MINUTE,
      leaseMs: 5 * MINUTE,
      run: async () => {
        const open = await riskService.countOpenBySeverity();
        const escalated = await RiskFlagModel.aggregate<{ _id: unknown; count: number }>([
          { $match: { status: { $in: ['OPEN', 'UNDER_REVIEW'] }, severity: 'HIGH' } },
          { $group: { _id: '$userId', count: { $sum: 1 } } },
          { $match: { count: { $gte: 3 } } },
          { $limit: 50 },
        ]);
        if (escalated.length) emitToAdmins('risk:escalation', { users: escalated.map((e) => ({ userId: String(e._id), highFlags: e.count })) });
        return { openBySeverity: Object.fromEntries(open.map((o) => [o._id, o.count])), escalatedUsers: escalated.length };
      },
    });
}

export function startJobs(): JobScheduler {
  scheduler = buildScheduler();
  scheduler.start();
  return scheduler;
}
