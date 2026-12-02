import { Schema, model, type Types } from 'mongoose';

export type IdempotencyStatus = 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export interface StoredResponse {
  statusCode: number;
  body: Record<string, unknown>;
}

export interface IdempotencyRecordDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  key: string;
  operation: string;
  requestFingerprint: string;
  status: IdempotencyStatus;
  /** Lease holder token. Completion is fenced on it, so a request that lost its lease cannot commit. */
  lockToken: string;
  lockedUntil: Date;
  transactionId?: Types.ObjectId | null;
  responseStatusCode?: number | null;
  responseBody?: Record<string, unknown> | null;
  attempts: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<IdempotencyRecordDoc>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    key: { type: String, required: true },
    operation: { type: String, required: true },
    requestFingerprint: { type: String, required: true },
    status: { type: String, enum: ['IN_PROGRESS', 'COMPLETED', 'FAILED'], required: true },
    lockToken: { type: String, required: true },
    lockedUntil: { type: Date, required: true },
    transactionId: { type: Schema.Types.ObjectId, default: null },
    responseStatusCode: { type: Number, default: null },
    responseBody: { type: Schema.Types.Mixed, default: null },
    attempts: { type: Number, default: 1 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'idempotency_records', versionKey: false, minimize: false },
);

// Race-free claim: two concurrent requests with the same (user, key) → exactly one insert wins.
schema.index({ userId: 1, key: 1 }, { unique: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ status: 1, lockedUntil: 1 });

export const IdempotencyRecordModel = model<IdempotencyRecordDoc>('IdempotencyRecord', schema);
