import { Schema, model, type Types } from 'mongoose';

export const WALLET_STATUSES = ['ACTIVE', 'FROZEN', 'CLOSED'] as const;
export type WalletStatus = (typeof WALLET_STATUSES)[number];
export type WalletType = 'USER' | 'SYSTEM';
export const SYSTEM_SETTLEMENT_CODE = 'EXTERNAL_SETTLEMENT';

export interface WalletDoc {
  _id: Types.ObjectId;
  userId: Types.ObjectId | null;
  type: WalletType;
  systemCode?: string | null;
  currency: string;
  /** Balance SNAPSHOT in minor units. The ledger is authoritative; reconciliation proves they match. */
  balance: number;
  status: WalletStatus;
  /** Optimistic-concurrency version, incremented by every write. */
  version: number;
  /** Number of ledger postings; the next posting gets entrySequence + 1. */
  entrySequence: number;
  frozenReason?: string | null;
  frozenAt?: Date | null;
  frozenBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const integer = { validator: Number.isSafeInteger, message: '{PATH} must be an integer' };

const walletSchema = new Schema<WalletDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    type: { type: String, enum: ['USER', 'SYSTEM'], required: true },
    systemCode: { type: String, default: null },
    currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
    balance: { type: Number, required: true, default: 0, validate: integer },
    status: { type: String, enum: WALLET_STATUSES, default: 'ACTIVE' },
    version: { type: Number, required: true, default: 0, validate: integer },
    entrySequence: { type: Number, required: true, default: 0, validate: integer },
    frozenReason: { type: String, default: null },
    frozenAt: { type: Date, default: null },
    frozenBy: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, collection: 'wallets', versionKey: false },
);

walletSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { type: 'USER' } });
walletSchema.index({ systemCode: 1, currency: 1 }, { unique: true, partialFilterExpression: { type: 'SYSTEM' } });
walletSchema.index({ status: 1 });

export const WalletModel = model<WalletDoc>('Wallet', walletSchema);
