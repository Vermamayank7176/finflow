import { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { metrics } from '../../infrastructure/metrics/metrics';
import { runInTransaction } from '../../infrastructure/database/transaction';
import { cache, CacheKeys } from '../../infrastructure/redis/cache.service';
import { AppError, NotFoundError } from '../../shared/errors/app-error';
import { buildPagination, toSkip } from '../../shared/http/pagination';
import { addMinutes } from '../../shared/utils/time';
import { auditService, currentAdminRole } from '../audit';
import { buildEvent, type EventEnvelope, type EventPayloads } from '../events/event-types';
import { enqueueEvents } from '../outbox/outbox.writer';
import { TransactionModel } from '../transactions/transaction.model';
import { UserModel } from '../users/user.model';
import { limitsService } from './limits.service';
import { RISK_THRESHOLDS, evaluateRules, type RiskContext } from './risk.rules';
import { RiskFlagModel, type RiskFlagDoc, type RiskFlagStatus, type RiskRule, type RiskSeverity } from './risk-flag.model';

const oid = (id: string) => new Types.ObjectId(id);
const PER_TRANSACTION_RULES: RiskRule[] = ['LARGE_TRANSFER', 'NEW_ACCOUNT_HIGH_VALUE', 'UNUSUAL_AMOUNT'];
const DEDUPE_WINDOW_MINUTES = 60;

async function flowsLastHour(walletId: Types.ObjectId) {
  const since = addMinutes(new Date(), -RISK_THRESHOLDS.passThroughWindowMinutes);
  const rows = await TransactionModel.aggregate<{ _id: 'in' | 'out'; total: number }>([
    { $match: { participantWalletIds: walletId, status: 'COMPLETED', createdAt: { $gte: since } } },
    { $group: { _id: { $cond: [{ $eq: ['$toWalletId', walletId] }, 'in', 'out'] }, total: { $sum: '$amount' } } },
  ]);
  return { incoming: rows.find((r) => r._id === 'in')?.total ?? 0, outgoing: rows.find((r) => r._id === 'out')?.total ?? 0 };
}

async function buildContext(event: EventEnvelope): Promise<{ ctx: RiskContext; userId: string; walletId: string; transactionId: string } | null> {
  const now = new Date();
  if (event.eventType === 'TRANSFER_FAILED') {
    const p = event.payload as EventPayloads['TRANSFER_FAILED'];
    const recentFailedCount = await TransactionModel.countDocuments({
      fromUserId: oid(p.fromUserId),
      type: 'TRANSFER',
      status: 'FAILED',
      createdAt: { $gte: addMinutes(now, -RISK_THRESHOLDS.failedWindowMinutes) },
    });
    return {
      userId: p.fromUserId,
      walletId: p.fromWalletId,
      transactionId: p.transactionId,
      ctx: {
        kind: 'TRANSFER_FAILED', amount: p.amount, largeTransferThreshold: Number.MAX_SAFE_INTEGER, newAccountMaxAmount: Number.MAX_SAFE_INTEGER,
        accountAgeDays: 0, recentCompletedCount: 0, recentFailedCount, recentToSameRecipientCount: 0, incomingLastHour: 0, outgoingLastHour: 0,
        historicalSum: 0, historicalCount: 0,
      },
    };
  }
  if (event.eventType !== 'TRANSFER_COMPLETED') return null;
  const p = event.payload as EventPayloads['TRANSFER_COMPLETED'];
  const fromUserId = oid(p.fromUserId);
  const [user, limits, recentCompletedCount, recentToSameRecipientCount, flows, history] = await Promise.all([
    UserModel.findById(fromUserId).select('createdAt').lean(),
    limitsService.getGlobalLimits(),
    TransactionModel.countDocuments({ fromUserId, type: 'TRANSFER', status: 'COMPLETED', createdAt: { $gte: addMinutes(now, -RISK_THRESHOLDS.velocityWindowMinutes) } }),
    TransactionModel.countDocuments({
      fromUserId,
      toUserId: oid(p.toUserId),
      type: 'TRANSFER',
      status: 'COMPLETED',
      createdAt: { $gte: addMinutes(now, -RISK_THRESHOLDS.repeatedRecipientWindowMinutes) },
    }),
    flowsLastHour(oid(p.fromWalletId)),
    TransactionModel.aggregate<{ sum: number; count: number }>([
      { $match: { fromUserId, type: 'TRANSFER', status: 'COMPLETED', _id: { $ne: oid(p.transactionId) }, createdAt: { $gte: addMinutes(now, -30 * 1440) } } },
      { $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
  ]);
  return {
    userId: p.fromUserId,
    walletId: p.fromWalletId,
    transactionId: p.transactionId,
    ctx: {
      kind: 'TRANSFER_COMPLETED',
      amount: p.amount,
      largeTransferThreshold: limits.largeTransferThreshold,
      newAccountMaxAmount: limits.newAccountMaxAmount,
      accountAgeDays: user ? Math.floor((now.getTime() - new Date(user.createdAt).getTime()) / 86_400_000) : 0,
      recentCompletedCount,
      recentFailedCount: 0,
      recentToSameRecipientCount,
      incomingLastHour: flows.incoming,
      outgoingLastHour: flows.outgoing,
      historicalSum: history[0]?.sum ?? 0,
      historicalCount: history[0]?.count ?? 0,
    },
  };
}

export const toRiskFlagDto = (f: RiskFlagDoc) => ({
  id: f._id.toString(),
  userId: f.userId.toString(),
  walletId: f.walletId?.toString() ?? null,
  transactionId: f.transactionId?.toString() ?? null,
  rule: f.rule,
  severity: f.severity,
  status: f.status,
  description: f.description,
  evidence: f.evidence,
  reviewedBy: f.reviewedBy?.toString() ?? null,
  reviewedAt: f.reviewedAt ? new Date(f.reviewedAt).toISOString() : null,
  resolutionNote: f.resolutionNote ?? null,
  createdAt: new Date(f.createdAt).toISOString(),
});

export const riskService = {
  /**
   * Evaluates the rules for one event and persists new flags + SUSPICIOUS_ACTIVITY_DETECTED
   * events in the caller's transaction. Windowed rules are de-duplicated: an open flag for the
   * same user and rule within the last hour suppresses a new one.
   */
  async evaluate(event: EventEnvelope, session: ClientSession): Promise<RiskFlagDoc[]> {
    const built = await buildContext(event);
    if (!built) return [];
    const findings = evaluateRules(built.ctx);
    if (findings.length === 0) return [];

    const created: RiskFlagDoc[] = [];
    for (const f of findings) {
      if (!PER_TRANSACTION_RULES.includes(f.rule)) {
        const recent = await RiskFlagModel.exists({
          userId: oid(built.userId),
          rule: f.rule,
          status: { $in: ['OPEN', 'UNDER_REVIEW'] },
          createdAt: { $gte: addMinutes(new Date(), -DEDUPE_WINDOW_MINUTES) },
        }).session(session);
        if (recent) continue;
      }
      const [flag] = await RiskFlagModel.create(
        [
          {
            userId: oid(built.userId),
            walletId: oid(built.walletId),
            transactionId: oid(built.transactionId),
            rule: f.rule,
            severity: f.severity,
            status: 'OPEN',
            description: f.description,
            evidence: f.evidence,
            sourceEventId: event.eventId,
          },
        ],
        { session },
      );
      created.push(flag!.toObject());
      metrics.riskFlagsTotal.inc({ rule: f.rule, severity: f.severity });
    }
    await enqueueEvents(
      created.map((flag) =>
        buildEvent(
          'SUSPICIOUS_ACTIVITY_DETECTED',
          { type: 'risk_flag', id: flag._id.toString() },
          {
            flagId: flag._id.toString(),
            userId: built.userId,
            walletId: built.walletId,
            transactionId: built.transactionId,
            rule: flag.rule,
            severity: flag.severity,
            description: flag.description,
          },
          { causationId: event.eventId, correlationId: event.correlationId },
        ),
      ),
      session,
    );
    return created;
  },

  async list(
    filter: { status?: RiskFlagStatus; severity?: RiskSeverity; rule?: RiskRule; userId?: string },
    page: { page: number; limit: number },
  ) {
    const q: QueryFilter<RiskFlagDoc> = {};
    if (filter.status) q.status = filter.status;
    if (filter.severity) q.severity = filter.severity;
    if (filter.rule) q.rule = filter.rule;
    if (filter.userId) q.userId = oid(filter.userId);
    const [items, total] = await Promise.all([
      RiskFlagModel.find(q).sort({ createdAt: -1 }).skip(toSkip(page)).limit(page.limit).lean<RiskFlagDoc[]>(),
      RiskFlagModel.countDocuments(q),
    ]);
    return { items: items.map(toRiskFlagDto), pagination: buildPagination(page, total) };
  },

  /** Admin review workflow. Terminal statuses (RESOLVED/DISMISSED) cannot be reopened. Audited. */
  async review(flagId: string, input: { status: Exclude<RiskFlagStatus, 'OPEN'>; note?: string }, actorId: string) {
    const updated = await runInTransaction(
      async (session) => {
        const flag = await RiskFlagModel.findOneAndUpdate(
          { _id: oid(flagId), status: { $in: ['OPEN', 'UNDER_REVIEW'] } },
          { $set: { status: input.status, reviewedBy: oid(actorId), reviewedAt: new Date(), resolutionNote: input.note ?? null } },
          { returnDocument: 'after', lean: true, session },
        );
        if (!flag) {
          const exists = await RiskFlagModel.exists({ _id: oid(flagId) }).session(session);
          if (!exists) throw new NotFoundError('RISK_FLAG_NOT_FOUND', 'Risk flag not found');
          throw new AppError('INVALID_STATE_TRANSITION', 'This flag has already been closed');
        }
        await auditService.record(
          {
            action: 'RISK_FLAG_REVIEWED',
            targetType: 'risk_flag',
            targetId: flagId,
            actorId,
            actorRole: currentAdminRole(),
            metadata: { status: input.status, rule: flag.rule, userId: flag.userId.toString(), note: input.note ?? null },
          },
          session,
        );
        return flag;
      },
      { label: 'risk.review' },
    );
    await cache.del(CacheKeys.adminDashboard());
    return toRiskFlagDto(updated);
  },

  countOpenBySeverity: () =>
    RiskFlagModel.aggregate<{ _id: RiskSeverity; count: number }>([
      { $match: { status: { $in: ['OPEN', 'UNDER_REVIEW'] } } },
      { $group: { _id: '$severity', count: { $sum: 1 } } },
    ]),
};
