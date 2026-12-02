import { Schema, model } from 'mongoose';

export interface JobLockDoc {
  _id: string;
  owner: string | null;
  lockedUntil: Date | null;
  nextRunAt: Date | null;
  lastStartedAt?: Date | null;
  lastFinishedAt?: Date | null;
  lastStatus?: 'SUCCESS' | 'FAILED' | null;
  lastError?: string | null;
  lastDurationMs?: number | null;
  lastResult?: Record<string, unknown> | null;
  runs: number;
}

const schema = new Schema<JobLockDoc>(
  {
    _id: { type: String, required: true },
    owner: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    nextRunAt: { type: Date, default: null },
    lastStartedAt: Date,
    lastFinishedAt: Date,
    lastStatus: { type: String, default: null },
    lastError: { type: String, default: null },
    lastDurationMs: Number,
    lastResult: { type: Schema.Types.Mixed, default: null },
    runs: { type: Number, default: 0 },
  },
  { collection: 'job_locks', versionKey: false, minimize: false },
);

export const JobLockModel = model<JobLockDoc>('JobLock', schema);
