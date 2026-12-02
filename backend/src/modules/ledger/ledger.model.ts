import { Schema, model, type Types } from 'mongoose';
import { makeAppendOnly } from '../../shared/utils/append-only';

export type LedgerDirection = 'DEBIT' | 'CREDIT';

/**
 * One posting of the double-entry ledger. Immutable once written.
 * Sign convention (wallet holder's view): CREDIT increases a balance, DEBIT decreases it.
 *   balance(wallet) = Σ CREDIT − Σ DEBIT
 */
export interface LedgerEntryDoc {
  _id: Types.ObjectId;
  transactionId: Types.ObjectId;
  transactionReference: string;
  transactionType: string;
  walletId: Types.ObjectId;
  direction: LedgerDirection;
  amount: number;
  currency: string;
  /** Wallet balance immediately after this posting. */
  balanceAfter: number;
  /** Per-wallet posting number: 1, 2, 3 … (gaps/duplicates are detectable). */
  sequence: number;
  description: string;
  createdAt: Date;
}

const ledgerSchema = new Schema<LedgerEntryDoc>(
  {
    transactionId: { type: Schema.Types.ObjectId, ref: 'Transaction', required: true },
    transactionReference: { type: String, required: true },
    transactionType: { type: String, required: true },
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true },
    direction: { type: String, enum: ['DEBIT', 'CREDIT'], required: true },
    amount: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger, message: 'amount must be an integer' } },
    currency: { type: String, required: true },
    balanceAfter: { type: Number, required: true, validate: { validator: Number.isSafeInteger, message: 'balanceAfter must be an integer' } },
    sequence: { type: Number, required: true, min: 1 },
    description: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'ledger_entries', versionKey: false },
);

ledgerSchema.index({ walletId: 1, sequence: -1 }, { unique: true });
ledgerSchema.index({ transactionId: 1, walletId: 1, direction: 1 }, { unique: true });
ledgerSchema.index({ createdAt: -1 });

makeAppendOnly(ledgerSchema, 'Ledger entry');

export const LedgerEntryModel = model<LedgerEntryDoc>('LedgerEntry', ledgerSchema);
