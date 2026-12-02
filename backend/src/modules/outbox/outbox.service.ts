import { Types } from 'mongoose';
import { metrics } from '../../infrastructure/metrics/metrics';
import { AppError, NotFoundError } from '../../shared/errors/app-error';
import { buildPagination, toSkip } from '../../shared/http/pagination';
import { auditService, currentAdminRole } from '../audit';
import { OutboxEventModel, OUTBOX_STATUSES, type OutboxStatus } from './outbox.model';
import { notifyOutbox } from './outbox.writer';

export const outboxService = {
  /** Backlog by status + age of the oldest unpublished event (also exported as gauges). */
  async stats() {
    const [byStatus, oldest] = await Promise.all([
      OutboxEventModel.aggregate<{ _id: OutboxStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      OutboxEventModel.findOne({ status: { $in: ['PENDING', 'PROCESSING'] } }).sort({ createdAt: 1 }).select('createdAt').lean(),
    ]);
    const counts = Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, 0])) as Record<OutboxStatus, number>;
    for (const row of byStatus) counts[row._id] = row.count;
    const oldestPendingSeconds = oldest ? Math.round((Date.now() - new Date(oldest.createdAt).getTime()) / 1000) : 0;
    for (const s of OUTBOX_STATUSES) metrics.outboxBacklog.set({ status: s }, counts[s]);
    metrics.outboxOldestPendingSeconds.set(oldestPendingSeconds);
    return { counts, backlog: counts.PENDING + counts.PROCESSING, oldestPendingSeconds };
  },

  async list(filter: { status?: OutboxStatus; eventType?: string }, page: { page: number; limit: number }) {
    const q = { ...(filter.status ? { status: filter.status } : {}), ...(filter.eventType ? { eventType: filter.eventType } : {}) };
    const [items, total] = await Promise.all([
      OutboxEventModel.find(q).sort({ createdAt: -1 }).skip(toSkip(page)).limit(page.limit).lean(),
      OutboxEventModel.countDocuments(q),
    ]);
    return {
      items: items.map((e) => ({
        id: e._id.toString(),
        eventId: e.eventId,
        eventType: e.eventType,
        topic: e.topic,
        status: e.status,
        attempts: e.attempts,
        lastError: e.lastError ?? null,
        availableAt: e.availableAt,
        publishedAt: e.publishedAt ?? null,
        createdAt: e.createdAt,
      })),
      pagination: buildPagination(page, total),
    };
  },

  /** Operator action: put a FAILED (dead) event back in the queue. Audited. */
  async requeue(eventId: string, actorId: string) {
    const doc = await OutboxEventModel.findOneAndUpdate(
      { eventId, status: 'FAILED' },
      { $set: { status: 'PENDING', attempts: 0, availableAt: new Date(), lastError: null } },
      { returnDocument: 'after', lean: true },
    );
    if (!doc) {
      const exists = await OutboxEventModel.exists({ eventId });
      if (!exists) throw new NotFoundError('OUTBOX_EVENT_NOT_FOUND', 'Outbox event not found');
      throw new AppError('OPERATION_NOT_ALLOWED', 'Only FAILED events can be requeued');
    }
    await auditService.recordSafe({
      action: 'OUTBOX_EVENT_REQUEUED',
      targetType: 'outbox_event',
      targetId: eventId,
      actorId,
      actorRole: currentAdminRole(),
      metadata: { eventType: doc.eventType },
    });
    notifyOutbox();
    return { eventId, status: doc.status, id: new Types.ObjectId(doc._id).toString() };
  },
};
