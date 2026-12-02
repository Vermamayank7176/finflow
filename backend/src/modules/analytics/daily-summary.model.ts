import { Schema, model, type Types } from 'mongoose';

/** Pre-aggregated platform statistics per UTC day (rollup written by the daily-summaries job). */
export interface DailySummaryDoc {
  _id: Types.ObjectId;
  day: string;
  transfersCompleted: number;
  transfersFailed: number;
  transferVolume: Record<string, number>;
  deposits: number;
  withdrawals: number;
  refunds: number;
  newUsers: number;
  riskFlagsRaised: number;
  generatedAt: Date;
}

const schema = new Schema<DailySummaryDoc>(
  {
    day: { type: String, required: true },
    transfersCompleted: { type: Number, default: 0 },
    transfersFailed: { type: Number, default: 0 },
    transferVolume: { type: Schema.Types.Mixed, default: {} },
    deposits: { type: Number, default: 0 },
    withdrawals: { type: Number, default: 0 },
    refunds: { type: Number, default: 0 },
    newUsers: { type: Number, default: 0 },
    riskFlagsRaised: { type: Number, default: 0 },
    generatedAt: { type: Date, required: true },
  },
  { collection: 'daily_summaries', versionKey: false, minimize: false },
);
schema.index({ day: 1 }, { unique: true });

export const DailySummaryModel = model<DailySummaryDoc>('DailySummary', schema);
