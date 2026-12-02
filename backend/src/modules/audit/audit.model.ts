import { Schema, model, type Types } from 'mongoose';
import { makeAppendOnly } from '../../shared/utils/append-only';

export const AUDIT_ACTIONS = [
  'USER_REGISTERED',
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'ACCOUNT_LOCKED',
  'LOGOUT',
  'LOGOUT_ALL',
  'SESSION_REVOKED',
  'TOKEN_REFRESHED_REUSE_DETECTED',
  'PASSWORD_CHANGED',
  'PROFILE_UPDATED',
  'TRANSFER_CREATED',
  'TRANSFER_COMPLETED',
  'TRANSFER_FAILED',
  'DEPOSIT_SIMULATED',
  'WITHDRAWAL_SIMULATED',
  'REFUND_SIMULATED',
  'WALLET_FROZEN',
  'WALLET_UNFROZEN',
  'WALLET_SNAPSHOT_RESYNCED',
  'USER_STATUS_CHANGED',
  'USER_ROLE_CHANGED',
  'USER_LIMITS_UPDATED',
  'TRANSFER_LIMITS_UPDATED',
  'RISK_FLAG_REVIEWED',
  'RECONCILIATION_RUN',
  'OUTBOX_EVENT_REQUEUED',
  'TRANSACTION_CANCELLED_STALE',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type ActorRole = 'USER' | 'ADMIN' | 'SUPER_ADMIN' | 'SYSTEM' | 'ANONYMOUS';

export interface AuditLogDoc {
  _id: Types.ObjectId;
  actorId?: Types.ObjectId | null;
  actorRole: ActorRole;
  action: AuditAction;
  targetType: string;
  targetId?: string | null;
  outcome: 'SUCCESS' | 'FAILURE';
  ip?: string;
  userAgent?: string;
  requestId?: string;
  correlationId?: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const auditSchema = new Schema<AuditLogDoc>(
  {
    actorId: { type: Schema.Types.ObjectId, default: null },
    actorRole: { type: String, enum: ['USER', 'ADMIN', 'SUPER_ADMIN', 'SYSTEM', 'ANONYMOUS'], required: true },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    targetType: { type: String, required: true },
    targetId: { type: String, default: null },
    outcome: { type: String, enum: ['SUCCESS', 'FAILURE'], default: 'SUCCESS' },
    ip: String,
    userAgent: String,
    requestId: String,
    correlationId: String,
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'audit_logs', minimize: false },
);

auditSchema.index({ createdAt: -1 });
auditSchema.index({ actorId: 1, createdAt: -1 });
auditSchema.index({ action: 1, createdAt: -1 });
auditSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });

makeAppendOnly(auditSchema, 'Audit log');

export const AuditLogModel = model<AuditLogDoc>('AuditLog', auditSchema);
