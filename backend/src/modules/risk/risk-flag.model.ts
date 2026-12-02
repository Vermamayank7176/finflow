import { Schema, model, type Types } from 'mongoose';

export const RISK_RULES = [
  'LARGE_TRANSFER',
  'HIGH_VELOCITY',
  'REPEATED_FAILED_TRANSFERS',
  'REPEATED_RECIPIENT',
  'NEW_ACCOUNT_HIGH_VALUE',
  'RAPID_PASS_THROUGH',
  'UNUSUAL_AMOUNT',
] as const;
export type RiskRule = (typeof RISK_RULES)[number];
export const RISK_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];
export const RISK_FLAG_STATUSES = ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] as const;
export type RiskFlagStatus = (typeof RISK_FLAG_STATUSES)[number];

export interface RiskFlagDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  walletId?: Types.ObjectId | null;
  transactionId?: Types.ObjectId | null;
  rule: RiskRule;
  severity: RiskSeverity;
  status: RiskFlagStatus;
  description: string;
  evidence: Record<string, unknown>;
  sourceEventId: string;
  reviewedBy?: Types.ObjectId | null;
  reviewedAt?: Date | null;
  resolutionNote?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<RiskFlagDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    walletId: { type: Schema.Types.ObjectId, default: null },
    transactionId: { type: Schema.Types.ObjectId, default: null },
    rule: { type: String, enum: RISK_RULES, required: true },
    severity: { type: String, enum: RISK_SEVERITIES, required: true },
    status: { type: String, enum: RISK_FLAG_STATUSES, default: 'OPEN' },
    description: { type: String, required: true },
    evidence: { type: Schema.Types.Mixed, default: {} },
    sourceEventId: { type: String, required: true },
    reviewedBy: { type: Schema.Types.ObjectId, default: null },
    reviewedAt: { type: Date, default: null },
    resolutionNote: { type: String, default: null },
  },
  { timestamps: true, collection: 'risk_flags', versionKey: false, minimize: false },
);

schema.index({ status: 1, severity: 1, createdAt: -1 });
schema.index({ userId: 1, rule: 1, createdAt: -1 });
schema.index({ sourceEventId: 1, rule: 1 }, { unique: true });
schema.index({ createdAt: -1 });

export const RiskFlagModel = model<RiskFlagDoc>('RiskFlag', schema);
