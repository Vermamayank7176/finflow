import { Schema, model, type Types } from 'mongoose';

export const TRANSACTION_TYPES = ['TRANSFER', 'DEPOSIT_SIMULATION', 'WITHDRAWAL_SIMULATION', 'REFUND_SIMULATION'] as const;
export const TRANSACTION_STATUSES = ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export interface TransactionDoc {
  _id: Types.ObjectId;
  reference: string;
  type: TransactionType;
  status: TransactionStatus;
  amount: number;
  currency: string;
  fromWalletId: Types.ObjectId;
  toWalletId: Types.ObjectId;
  fromUserId: Types.ObjectId | null;
  toUserId: Types.ObjectId | null;
  /** Display names captured at transaction time (statement semantics; avoids N+1 lookups). */
  fromName: string;
  toName: string;
  /** Bounded (≤ 2) — indexed for "my transactions" queries. */
  participantWalletIds: Types.ObjectId[];
  initiatedByUserId: Types.ObjectId;
  initiatedByRole: 'USER' | 'ADMIN' | 'SYSTEM';
  description: string;
  idempotencyKey?: string | null;
  failureCode?: string | null;
  failureReason?: string | null;
  relatedTransactionId?: Types.ObjectId | null;
  refundTransactionId?: Types.ObjectId | null;
  refundedAt?: Date | null;
  simulated: boolean;
  metadata: Record<string, unknown>;
  completedAt?: Date | null;
  failedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const integerAmount = { validator: Number.isSafeInteger, message: '{PATH} must be an integer' };

const transactionSchema = new Schema<TransactionDoc>(
  {
    reference: { type: String, required: true },
    type: { type: String, enum: TRANSACTION_TYPES, required: true },
    status: { type: String, enum: TRANSACTION_STATUSES, required: true },
    amount: { type: Number, required: true, min: 1, validate: integerAmount },
    currency: { type: String, required: true },
    fromWalletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true },
    toWalletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true },
    fromUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    toUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    fromName: { type: String, required: true },
    toName: { type: String, required: true },
    participantWalletIds: {
      type: [Schema.Types.ObjectId],
      validate: { validator: (v: unknown[]) => v.length >= 1 && v.length <= 2, message: 'participantWalletIds must hold 1–2 ids' },
    },
    initiatedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    initiatedByRole: { type: String, enum: ['USER', 'ADMIN', 'SYSTEM'], required: true },
    description: { type: String, default: '', maxlength: 140 },
    idempotencyKey: { type: String, default: null },
    failureCode: { type: String, default: null },
    failureReason: { type: String, default: null },
    relatedTransactionId: { type: Schema.Types.ObjectId, default: null },
    refundTransactionId: { type: Schema.Types.ObjectId, default: null },
    refundedAt: { type: Date, default: null },
    simulated: { type: Boolean, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    completedAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'transactions', versionKey: false, minimize: false },
);

transactionSchema.index({ reference: 1 }, { unique: true });
transactionSchema.index({ participantWalletIds: 1, createdAt: -1 });
transactionSchema.index(
  { initiatedByUserId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);
// At most ONE completed refund per original transfer — enforced by the database itself.
transactionSchema.index(
  { relatedTransactionId: 1 },
  { unique: true, partialFilterExpression: { type: 'REFUND_SIMULATION', status: 'COMPLETED' } },
);
transactionSchema.index({ status: 1, createdAt: -1 });
transactionSchema.index({ type: 1, status: 1, createdAt: -1 });
transactionSchema.index({ fromUserId: 1, toUserId: 1, createdAt: -1 });
transactionSchema.index({ createdAt: -1 });

export const TransactionModel = model<TransactionDoc>('Transaction', transactionSchema);
