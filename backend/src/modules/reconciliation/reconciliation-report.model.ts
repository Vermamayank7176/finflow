import { Schema, model, type Types } from 'mongoose';

export const DISCREPANCY_TYPES = [
  'BALANCE_MISMATCH',
  'NEGATIVE_BALANCE',
  'SEQUENCE_MISMATCH',
  'LAST_BALANCE_AFTER_MISMATCH',
  'MISSING_LEDGER_ENTRIES',
  'UNBALANCED_TRANSACTION',
  'LEDGER_WALLET_MISMATCH',
  'INCONSISTENT_TRANSACTION_STATE',
  'ORPHAN_LEDGER_ENTRY',
  'DUPLICATE_LEDGER_ENTRY',
  'REFUND_LINK_MISMATCH',
  'STALE_TRANSACTION',
  'GLOBAL_IMBALANCE',
] as const;
export type DiscrepancyType = (typeof DISCREPANCY_TYPES)[number];

export interface Discrepancy {
  type: DiscrepancyType;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  message: string;
  walletId?: string;
  transactionId?: string;
  reference?: string;
  currency?: string;
  expected?: unknown;
  actual?: unknown;
}

export const MAX_STORED_DISCREPANCIES = 500;

export interface ReconciliationReportDoc {
  _id: Types.ObjectId;
  scope: 'FULL' | 'WALLET';
  walletId?: Types.ObjectId | null;
  trigger: 'SCHEDULED' | 'MANUAL';
  triggeredBy?: Types.ObjectId | null;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  startedAt: Date;
  completedAt?: Date | null;
  durationMs?: number | null;
  summary: {
    walletsChecked: number;
    transactionsChecked: number;
    ledgerEntriesChecked: number;
    totalDebits: number;
    totalCredits: number;
    netByCurrency: Record<string, number>;
    discrepancyCount: number;
    byType: Partial<Record<DiscrepancyType, number>>;
  };
  discrepancies: Discrepancy[];
  discrepanciesTruncated: boolean;
  error?: string | null;
  createdAt: Date;
}

const schema = new Schema<ReconciliationReportDoc>(
  {
    scope: { type: String, enum: ['FULL', 'WALLET'], required: true },
    walletId: { type: Schema.Types.ObjectId, default: null },
    trigger: { type: String, enum: ['SCHEDULED', 'MANUAL'], required: true },
    triggeredBy: { type: Schema.Types.ObjectId, default: null },
    status: { type: String, enum: ['RUNNING', 'COMPLETED', 'FAILED'], required: true },
    startedAt: { type: Date, required: true },
    completedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    summary: { type: Schema.Types.Mixed, default: {} },
    // Bounded: at most MAX_STORED_DISCREPANCIES are stored; the count is always exact.
    discrepancies: { type: Schema.Types.Mixed, default: [] },
    discrepanciesTruncated: { type: Boolean, default: false },
    error: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'reconciliation_reports', versionKey: false, minimize: false },
);

schema.index({ createdAt: -1 });
schema.index({ scope: 1, walletId: 1, createdAt: -1 });

export const ReconciliationReportModel = model<ReconciliationReportDoc>('ReconciliationReport', schema);
