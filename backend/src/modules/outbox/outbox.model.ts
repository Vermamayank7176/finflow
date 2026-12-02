import { Schema, model, type Types } from 'mongoose';

export const OUTBOX_STATUSES = ['PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export interface OutboxEventDoc {
  _id: Types.ObjectId;
  eventId: string;
  eventType: string;
  topic: string;
  partitionKey: string;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  lastError?: string;
  availableAt: Date;
  lockToken?: string | null;
  lockedUntil?: Date | null;
  publishedAt?: Date;
  expireAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const outboxSchema = new Schema<OutboxEventDoc>(
  {
    eventId: { type: String, required: true },
    eventType: { type: String, required: true },
    topic: { type: String, required: true },
    partitionKey: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: OUTBOX_STATUSES, default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    lastError: String,
    availableAt: { type: Date, default: () => new Date() },
    lockToken: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    publishedAt: Date,
    expireAt: Date,
  },
  { timestamps: true, collection: 'outbox_events', minimize: false },
);

outboxSchema.index({ eventId: 1 }, { unique: true });
outboxSchema.index({ status: 1, availableAt: 1 });
outboxSchema.index({ status: 1, lockedUntil: 1 });
outboxSchema.index({ lockToken: 1 }, { sparse: true });
outboxSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const OutboxEventModel = model<OutboxEventDoc>('OutboxEvent', outboxSchema);
