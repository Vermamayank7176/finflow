import { formatMinor } from '../../shared/utils/money';
import type { WalletDoc } from './wallet.model';

export interface WalletDto {
  id: string;
  userId: string | null;
  type: WalletDoc['type'];
  currency: string;
  balance: number;
  balanceFormatted: string;
  status: WalletDoc['status'];
  version: number;
  frozenReason: string | null;
  frozenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const toWalletDto = (w: WalletDoc): WalletDto => ({
  id: w._id.toString(),
  userId: w.userId ? w.userId.toString() : null,
  type: w.type,
  currency: w.currency,
  balance: w.balance,
  balanceFormatted: formatMinor(w.balance, w.currency),
  status: w.status,
  version: w.version,
  frozenReason: w.frozenReason ?? null,
  frozenAt: w.frozenAt ? new Date(w.frozenAt).toISOString() : null,
  createdAt: new Date(w.createdAt).toISOString(),
  updatedAt: new Date(w.updatedAt).toISOString(),
});
