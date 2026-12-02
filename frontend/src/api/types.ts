export type Role = 'USER' | 'ADMIN' | 'SUPER_ADMIN';
/** Hierarchy: USER < ADMIN < SUPER_ADMIN. */
export const isAdmin = (role?: string | null) => role === 'ADMIN' || role === 'SUPER_ADMIN';
export const isSuperAdmin = (role?: string | null) => role === 'SUPER_ADMIN';
export const ROLE_LABEL: Record<Role, string> = { USER: 'User', ADMIN: 'Admin', SUPER_ADMIN: 'Super Admin' };
export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
export type WalletStatus = 'ACTIVE' | 'FROZEN' | 'CLOSED';
export type TxType = 'TRANSFER' | 'DEPOSIT_SIMULATION' | 'WITHDRAWAL_SIMULATION' | 'REFUND_SIMULATION';
export type TxStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
export interface Page<T> {
  items: T[];
  pagination: Pagination;
}

export interface User {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  status: UserStatus;
  createdAt: string;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
}

export interface AdminUser extends User {
  statusReason: string | null;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  limitsOverride: { maxTransferAmount?: number | null; dailyAmountLimit?: number | null; dailyCountLimit?: number | null } | null;
  wallet?: { id: string; balance: number; currency: string; status: WalletStatus } | null;
}

export interface Wallet {
  id: string;
  userId: string | null;
  type: 'USER' | 'SYSTEM';
  currency: string;
  balance: number;
  balanceFormatted: string;
  status: WalletStatus;
  version: number;
  frozenReason: string | null;
  frozenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Party {
  walletId: string;
  name: string;
  userId?: string | null;
}

export interface Transaction {
  id: string;
  reference: string;
  type: TxType;
  status: TxStatus;
  simulated: boolean;
  amount: number;
  amountFormatted: string;
  currency: string;
  direction: 'DEBIT' | 'CREDIT' | null;
  counterparty: Party | null;
  from: Party;
  to: Party;
  description: string;
  failureCode: string | null;
  failureReason: string | null;
  relatedTransactionId: string | null;
  refundTransactionId: string | null;
  refundedAt: string | null;
  createdAt: string;
  completedAt: string | null;
  failedAt: string | null;
}

export interface LedgerEntry {
  id: string;
  transactionId: string;
  transactionReference: string;
  transactionType: TxType;
  walletId: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: number;
  amountFormatted: string;
  currency: string;
  balanceAfter: number;
  balanceAfterFormatted: string;
  sequence: number;
  description: string;
  createdAt: string;
}

export interface TransactionDetail extends Transaction {
  refundable: boolean;
  ledgerEntries: LedgerEntry[];
  ledger: { totalDebit: number; totalCredit: number; balanced: boolean };
}

export interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  data: Record<string, unknown>;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface Session {
  id: string;
  current: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

export interface Recipient {
  walletId: string;
  fullName: string;
  emailMasked: string;
  currency: string;
}

export interface DashboardData {
  wallet: Wallet;
  stats: {
    currency: string;
    totals: { incoming: number; outgoing: number; incomingCount: number; outgoingCount: number };
    last30Days: { incoming: number; outgoing: number };
    daily: { date: string; incoming: number; outgoing: number }[];
    recentTransactions: Transaction[];
    generatedAt: string;
  };
  unreadNotifications: number;
}

export interface WalletSummary {
  wallet: Wallet;
  ledger: { totalCredits: number; totalDebits: number; ledgerBalance: number; entries: number; snapshotMatchesLedger: boolean };
  usageToday: { day: string; outgoingAmount: number; outgoingCount: number; remainingAmount: number; remainingCount: number };
  limits: { minAmount: number; maxAmount: number; dailyAmountLimit: number; dailyCountLimit: number; newAccount: boolean };
}

export interface RiskFlag {
  id: string;
  userId: string;
  walletId: string | null;
  transactionId: string | null;
  rule: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  status: 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED';
  description: string;
  evidence: Record<string, unknown>;
  reviewedBy: string | null;
  reviewedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: 'SUCCESS' | 'FAILURE';
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface DaySummary {
  day: string;
  transfersCompleted: number;
  transfersFailed: number;
  transferVolume: Record<string, number>;
  deposits: number;
  withdrawals: number;
  refunds: number;
  newUsers: number;
  riskFlagsRaised: number;
  totalUsers?: number;
}

export interface Discrepancy {
  type: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  message: string;
  walletId?: string;
  transactionId?: string;
  reference?: string;
  currency?: string;
  expected?: unknown;
  actual?: unknown;
}

export interface ReconciliationReport {
  id: string;
  scope: 'FULL' | 'WALLET';
  walletId: string | null;
  trigger: 'SCHEDULED' | 'MANUAL';
  triggeredBy: string | null;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  healthy: boolean;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  summary: {
    walletsChecked: number;
    transactionsChecked: number;
    ledgerEntriesChecked: number;
    totalDebits: number;
    totalCredits: number;
    netByCurrency: Record<string, number>;
    discrepancyCount: number;
    byType: Record<string, number>;
  };
  discrepancies?: Discrepancy[];
  discrepanciesTruncated?: boolean;
  error: string | null;
}

export interface TransferLimits {
  minAmount: number;
  maxAmount: number;
  dailyAmountLimit: number;
  dailyCountLimit: number;
  newAccountAgeDays: number;
  newAccountMaxAmount: number;
  newAccountDailyAmountLimit: number;
  largeTransferThreshold: number;
  version: number;
}
