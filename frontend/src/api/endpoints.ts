import { api, authCookieRequest, get, getPage, send, tokenStore } from './client';
import type {
  AdminUser,
  AuditLog,
  DashboardData,
  DaySummary,
  LedgerEntry,
  Notification,
  Recipient,
  ReconciliationReport,
  RiskFlag,
  Session,
  Transaction,
  TransactionDetail,
  TransferLimits,
  User,
  Wallet,
  WalletSummary,
} from './types';

export interface AuthPayload {
  user: User;
  accessToken: string;
  expiresIn: number;
  wallet?: Wallet;
}

/** Money-moving calls carry an Idempotency-Key and expose whether the server replayed. */
async function moneyPost<T>(url: string, body: unknown, idempotencyKey: string): Promise<{ data: T; replayed: boolean }> {
  const res = await api.post(url, body, { headers: { 'Idempotency-Key': idempotencyKey } });
  return { data: res.data.data as T, replayed: res.headers['idempotent-replayed'] === 'true' };
}

export const authApi = {
  async login(email: string, password: string) {
    const data = await send<AuthPayload>('post', '/auth/login', { email, password });
    tokenStore.set(data.accessToken);
    return data;
  },
  async register(body: { fullName: string; email: string; password: string; confirmPassword: string; currency?: string }) {
    const data = await send<AuthPayload>('post', '/auth/register', body);
    tokenStore.set(data.accessToken);
    return data;
  },
  async logout() {
    await authCookieRequest('/auth/logout').catch(() => undefined);
    tokenStore.set(null);
  },
  async logoutAll() {
    await send('post', '/auth/logout-all');
    tokenStore.set(null);
  },
  me: () => get<{ user: User; wallet: Wallet | null }>('/auth/me'),
  sessions: () => get<Session[]>('/auth/sessions'),
  revokeSession: (id: string) => send('delete', `/auth/sessions/${id}`),
};

export const userApi = {
  profile: () => get<User>('/users/profile'),
  updateProfile: (body: { fullName: string }) => send<User>('patch', '/users/profile', body),
  async changePassword(body: { currentPassword: string; newPassword: string; confirmPassword: string }) {
    const data = await send<{ accessToken: string; message: string }>('patch', '/users/change-password', body);
    tokenStore.set(data.accessToken);
    return data;
  },
  lookupRecipient: (email: string) => get<Recipient>('/users/recipients/lookup', { email }),
};

export type TxQuery = Partial<{
  page: number;
  limit: number;
  sortBy: 'createdAt' | 'amount';
  sortOrder: 'asc' | 'desc';
  type: string;
  status: string;
  direction: 'SENT' | 'RECEIVED';
  from: string;
  to: string;
  search: string;
}>;

export const walletApi = {
  wallet: () => get<Wallet>('/wallet'),
  balance: () => get<{ walletId: string; balance: number; balanceFormatted: string; currency: string; status: string; asOf: string }>('/wallet/balance'),
  summary: () => get<WalletSummary>('/wallet/summary'),
  ledger: (params: object) => getPage<LedgerEntry>('/wallet/ledger', params),
  transactions: (params: TxQuery) => getPage<Transaction>('/wallet/transactions', params),
  deposit: (body: { amount: number; currency: string; description?: string }, key: string) => moneyPost<Transaction>('/wallet/deposit-simulation', body, key),
  withdraw: (body: { amount: number; currency: string; description?: string }, key: string) => moneyPost<Transaction>('/wallet/withdrawal-simulation', body, key),
  dashboard: () => get<DashboardData>('/analytics/dashboard'),
};

export const transferApi = {
  create: (body: { recipientEmail?: string; recipientWalletId?: string; amount: number; currency: string; description?: string }, key: string) =>
    moneyPost<Transaction>('/transfers', body, key),
  list: (params: TxQuery) => getPage<Transaction>('/transfers', params),
  detail: (id: string) => get<TransactionDetail>(`/transfers/${id}`),
  recentRecipients: () => get<{ walletId: string; name: string; lastTransferAt: string; transfers: number }[]>('/transfers/recipients/recent'),
  refund: (id: string, reason: string | undefined, key: string) => moneyPost<Transaction>(`/transfers/${id}/refund-simulation`, { reason }, key),
};

export const notificationApi = {
  list: (params: { page?: number; limit?: number; status?: 'all' | 'unread' | 'read' }) => getPage<Notification>('/notifications', params),
  unreadCount: () => get<{ unread: number }>('/notifications/unread-count'),
  markRead: (id: string) => send<Notification>('patch', `/notifications/${id}/read`),
  markAllRead: () => send<{ updated: number }>('patch', '/notifications/read-all'),
};

export interface AdminDashboard {
  users: { total: number; active: number; suspended: number; closed: number; newToday: number };
  wallets: { total: number; active: number; frozen: number };
  transfers: { total: number; completed: number; failed: number; processing: number; today: { completed: number; failed: number } };
  simulatedVolume: Record<string, number>;
  suspiciousActivity: { open: number; bySeverity: Record<string, number> };
  outbox: { counts: Record<string, number>; backlog: number; oldestPendingSeconds: number };
  lastReconciliation: ReconciliationReport | null;
  daily: DaySummary[];
  generatedAt: string;
}

export const adminApi = {
  dashboard: () => get<AdminDashboard>('/admin/dashboard'),
  analytics: (days: number) => get<{ days: number; daily: DaySummary[] }>('/admin/analytics', { days }),
  users: (params: object) => getPage<AdminUser>('/admin/users', params),
  user: (id: string) =>
    get<{
      user: AdminUser;
      wallet: Wallet | null;
      activeSessions: number;
      effectiveLimits: { minAmount: number; maxAmount: number; dailyAmountLimit: number; dailyCountLimit: number; newAccount: boolean };
      openRiskFlags: RiskFlag[];
      recentTransactions: Transaction[];
    }>(`/admin/users/${id}`),
  setUserStatus: (id: string, status: string, reason: string) => send<AdminUser>('patch', `/admin/users/${id}/status`, { status, reason }),
  setUserRole: (id: string, role: 'USER' | 'ADMIN', reason: string) => send<AdminUser>('patch', `/admin/users/${id}/role`, { role, reason }),
  setUserLimits: (id: string, limits: AdminUser['limitsOverride']) => send<AdminUser>('patch', `/admin/users/${id}/limits`, { limits }),
  wallets: (params: object) => getPage<Wallet & { owner: { id: string; fullName: string; email: string; status: string } | null }>('/admin/wallets', params),
  freeze: (id: string, reason: string, expectedVersion?: number) => send<Wallet>('patch', `/admin/wallets/${id}/freeze`, { reason, expectedVersion }),
  unfreeze: (id: string, reason: string, expectedVersion?: number) => send<Wallet>('patch', `/admin/wallets/${id}/unfreeze`, { reason, expectedVersion }),
  deposit: (walletId: string, body: { amount: number; currency: string; description?: string }, key: string) =>
    moneyPost<Transaction>(`/admin/wallets/${walletId}/deposit-simulation`, body, key),
  transactions: (params: object) => getPage<Transaction>('/admin/transactions', params),
  transaction: (id: string) =>
    get<{
      transaction: Transaction;
      metadata: Record<string, unknown>;
      initiatedBy: { userId: string; role: string };
      idempotencyKey: string | null;
      ledgerEntries: LedgerEntry[];
      ledgerVerification: { entries: number; totalDebit: number; totalCredit: number; balanced: boolean };
      relatedTransaction: Transaction | null;
      refundTransaction: Transaction | null;
      riskFlags: RiskFlag[];
      auditTrail: { id: string; action: string; actorId: string | null; actorRole: string; outcome: string; metadata: Record<string, unknown>; createdAt: string }[];
    }>(`/admin/transactions/${id}`),
  refund: (id: string, reason: string, key: string) => moneyPost<Transaction>(`/admin/transactions/${id}/refund-simulation`, { reason }, key),
  ledger: (params: object) => getPage<LedgerEntry>('/admin/ledger', params),
  auditLogs: (params: object) => getPage<AuditLog>('/admin/audit-logs', params),
  riskFlags: (params: object) => getPage<RiskFlag>('/admin/suspicious-activity', params),
  reviewFlag: (id: string, status: string, note?: string) => send<RiskFlag>('patch', `/admin/suspicious-activity/${id}`, { status, note }),
  limits: () => get<TransferLimits>('/admin/settings/transfer-limits'),
  updateLimits: (limits: Omit<TransferLimits, 'version'>, expectedVersion: number) =>
    send<TransferLimits>('put', '/admin/settings/transfer-limits', { limits, expectedVersion }),
  reports: (params: object) => getPage<ReconciliationReport>('/admin/reconciliation', params),
  report: (id: string) => get<ReconciliationReport>(`/admin/reconciliation/reports/${id}`),
  runReconciliation: () => send<ReconciliationReport>('post', '/admin/reconciliation/run'),
  reconcileWallet: (walletId: string) => get<ReconciliationReport>(`/admin/reconciliation/${walletId}`),
  resync: (walletId: string, reason: string) => send<{ before: number; after: number; wallet: Wallet }>('post', `/admin/reconciliation/${walletId}/resync-snapshot`, { reason }),
  outbox: (params: object) =>
    getPage<{ id: string; eventId: string; eventType: string; topic: string; status: string; attempts: number; lastError: string | null; createdAt: string; publishedAt: string | null }>(
      '/admin/outbox',
      params,
    ),
  requeue: (eventId: string) => send('post', `/admin/outbox/${eventId}/requeue`),
  system: () =>
    get<{
      health: { status: string; ready: boolean; uptimeSeconds: number; components: Record<string, { status: string; latencyMs?: number; critical: boolean; details?: Record<string, unknown> }> };
      eventBus: { transport: string; consumerLag: Record<string, Record<string, number>> };
      outbox: { counts: Record<string, number>; backlog: number; oldestPendingSeconds: number };
      jobs: { name: string; running: boolean; lastStatus: string | null; lastFinishedAt: string | null; lastDurationMs: number | null; lastError: string | null; nextRunAt: string | null; runs: number }[];
      process: { pid: number; node: string; uptimeSeconds: number; memoryMb: { rss: number; heapUsed: number }; hostname: string };
    }>('/admin/system/health'),
};
