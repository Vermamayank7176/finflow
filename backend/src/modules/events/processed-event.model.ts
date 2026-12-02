import { Schema, model, type Types } from 'mongoose';

/** Idempotent-consumer ledger: one row per (consumer group, event). */
export interface ProcessedEventDoc {
  _id: Types.ObjectId;
  consumerGroup: string;
  eventId: string;
  eventType: string;
  processedAt: Date;
}

const schema = new Schema<ProcessedEventDoc>(
  {
    consumerGroup: { type: String, required: true },
    eventId: { type: String, required: true },
    eventType: { type: String, required: true },
    processedAt: { type: Date, default: () => new Date() },
  },
  { collection: 'processed_events', versionKey: false },
);

schema.index({ consumerGroup: 1, eventId: 1 }, { unique: true });
schema.index({ processedAt: 1 }, { expireAfterSeconds: 30 * 86_400 });

export const ProcessedEventModel = model<ProcessedEventDoc>('ProcessedEvent', schema);
