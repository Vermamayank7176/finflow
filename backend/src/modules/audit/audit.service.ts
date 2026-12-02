import type { ClientSession, QueryFilter } from 'mongoose';
import { Types } from 'mongoose';
import { logger } from '../../infrastructure/logger/logger';
import { getContext } from '../../shared/context/request-context';
import { buildPagination, toSkip, type Paginated } from '../../shared/http/pagination';
import { AuditLogModel, type ActorRole, type AuditAction, type AuditLogDoc } from './audit.model';

export interface AuditEntry {
  action: AuditAction;
  targetType: string;
  targetId?: string | null;
  actorId?: string | null;
  actorRole?: ActorRole;
  outcome?: 'SUCCESS' | 'FAILURE';
  metadata?: Record<string, unknown>;
}

const FORBIDDEN_METADATA_KEYS = /pass(word)?|token|secret|authorization|cookie|hash/i;

/** Defence in depth: never persist credentials in audit metadata even if a caller passes them. */
const scrubMetadata = (meta: Record<string, unknown> = {}): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(meta)
      .filter(([k]) => !FORBIDDEN_METADATA_KEYS.test(k))
      .map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Types.ObjectId) ? scrubMetadata(v as Record<string, unknown>) : v]),
  );

const toDoc = (entry: AuditEntry) => {
  const ctx = getContext();
  const actorId = entry.actorId !== undefined ? entry.actorId : (ctx?.userId ?? null);
  return {
    actorId: actorId ? new Types.ObjectId(actorId) : null,
    actorRole: entry.actorRole ?? ((ctx?.role as ActorRole | undefined) ?? (actorId ? 'USER' : 'ANONYMOUS')),
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    outcome: entry.outcome ?? 'SUCCESS',
    ip: ctx?.ip,
    userAgent: ctx?.userAgent,
    requestId: ctx?.requestId,
    correlationId: ctx?.correlationId,
    metadata: scrubMetadata(entry.metadata),
  };
};

/** The acting administrator's real role (ADMIN or SUPER_ADMIN) for audit records. */
export const currentAdminRole = (): ActorRole => (getContext()?.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN');

export const auditService = {
  /** Records an audit event. With a session, it commits/rolls back with the business change. */
  async record(entry: AuditEntry, session?: ClientSession): Promise<void> {
    await AuditLogModel.create([toDoc(entry)], { session });
  },

  /** Best-effort variant for flows without a transaction (e.g. failed logins). Never throws. */
  async recordSafe(entry: AuditEntry): Promise<void> {
    try {
      await AuditLogModel.create([toDoc(entry)]);
    } catch (err) {
      logger.error({ err, action: entry.action }, 'Failed to write audit log');
    }
  },

  async list(
    filters: { actorId?: string; action?: string; targetType?: string; targetId?: string; from?: Date; to?: Date; outcome?: string },
    page: { page: number; limit: number },
  ): Promise<Paginated<AuditLogDoc>> {
    const q: QueryFilter<AuditLogDoc> = {};
    if (filters.actorId) q.actorId = new Types.ObjectId(filters.actorId);
    if (filters.action) q.action = filters.action as AuditAction;
    if (filters.targetType) q.targetType = filters.targetType;
    if (filters.targetId) q.targetId = filters.targetId;
    if (filters.outcome) q.outcome = filters.outcome as 'SUCCESS' | 'FAILURE';
    if (filters.from || filters.to) q.createdAt = { ...(filters.from ? { $gte: filters.from } : {}), ...(filters.to ? { $lte: filters.to } : {}) };
    const [items, total] = await Promise.all([
      AuditLogModel.find(q).sort({ createdAt: -1 }).skip(toSkip(page)).limit(page.limit).lean(),
      AuditLogModel.countDocuments(q),
    ]);
    return { items: items as AuditLogDoc[], pagination: buildPagination(page, total) };
  },
};
