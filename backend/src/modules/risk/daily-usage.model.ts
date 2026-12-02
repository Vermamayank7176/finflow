import { Schema, model, type Types } from 'mongoose';

/** Outgoing totals per wallet per UTC day — enforces daily limits atomically inside transfers. */
export interface DailyUsageDoc {
  _id: Types.ObjectId;
  walletId: Types.ObjectId;
  day: string;
  outgoingAmount: number;
  outgoingCount: number;
  expiresAt: Date;
}

const schema = new Schema<DailyUsageDoc>(
  {
    walletId: { type: Schema.Types.ObjectId, required: true },
    day: { type: String, required: true },
    outgoingAmount: { type: Number, default: 0 },
    outgoingCount: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'daily_usage', versionKey: false },
);

schema.index({ walletId: 1, day: 1 }, { unique: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const DailyUsageModel = model<DailyUsageDoc>('DailyUsage', schema);
