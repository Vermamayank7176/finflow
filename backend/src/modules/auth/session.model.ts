import { Schema, model, type Types } from 'mongoose';

export const SESSION_REVOKE_REASONS = [
  'LOGOUT',
  'LOGOUT_ALL',
  'TOKEN_REUSE',
  'PASSWORD_CHANGED',
  'USER_SUSPENDED',
  'REVOKED_BY_USER',
] as const;
export type SessionRevokeReason = (typeof SESSION_REVOKE_REASONS)[number];

/** One document per logged-in device = one refresh-token family. */
export interface SessionDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  refreshTokenHash: string;
  previousRefreshTokenHash?: string | null;
  rotatedAt?: Date | null;
  rotationCount: number;
  userAgent?: string;
  ip?: string;
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt?: Date | null;
  revokedReason?: SessionRevokeReason | null;
  createdAt: Date;
  updatedAt: Date;
}

const sessionSchema = new Schema<SessionDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    refreshTokenHash: { type: String, required: true },
    previousRefreshTokenHash: { type: String, default: null },
    rotatedAt: { type: Date, default: null },
    rotationCount: { type: Number, default: 0 },
    userAgent: String,
    ip: String,
    lastUsedAt: { type: Date, default: () => new Date() },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, enum: SESSION_REVOKE_REASONS, default: null },
  },
  { timestamps: true, collection: 'sessions', versionKey: false },
);

sessionSchema.index({ userId: 1, revokedAt: 1 });
// Expired sessions are removed by MongoDB's TTL monitor.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SessionModel = model<SessionDoc>('Session', sessionSchema);
