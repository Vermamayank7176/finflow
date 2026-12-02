import { Schema, model, type Types } from 'mongoose';

export const ROLES = ['USER', 'ADMIN', 'SUPER_ADMIN'] as const;
export const USER_STATUSES = ['ACTIVE', 'SUSPENDED', 'CLOSED'] as const;
export type UserRole = (typeof ROLES)[number];
export type UserStatus = (typeof USER_STATUSES)[number];

export interface UserLimitsOverride {
  maxTransferAmount?: number | null;
  dailyAmountLimit?: number | null;
  dailyCountLimit?: number | null;
}

export interface UserDoc {
  _id: Types.ObjectId;
  fullName: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  statusReason?: string | null;
  tokenVersion: number;
  failedLoginAttempts: number;
  lockUntil?: Date | null;
  limitsOverride?: UserLimitsOverride | null;
  lastLoginAt?: Date | null;
  passwordChangedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    // Never selected by default: password hashes must not leak through generic queries.
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: 'USER' },
    status: { type: String, enum: USER_STATUSES, default: 'ACTIVE' },
    statusReason: { type: String, default: null },
    tokenVersion: { type: Number, default: 0 },
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    limitsOverride: {
      type: new Schema(
        { maxTransferAmount: Number, dailyAmountLimit: Number, dailyCountLimit: Number },
        { _id: false },
      ),
      default: null,
    },
    lastLoginAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'users', versionKey: false },
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ status: 1, createdAt: -1 });
userSchema.index({ role: 1 });
userSchema.index({ createdAt: -1 });

export const UserModel = model<UserDoc>('User', userSchema);
