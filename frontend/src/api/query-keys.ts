/** Central TanStack Query keys — invalidation targets for socket events and mutations. */
export const qk = {
  me: ['me'] as const,
  dashboard: ['dashboard'] as const,
  wallet: ['wallet'] as const,
  summary: ['wallet', 'summary'] as const,
  transactions: (params?: object) => ['transactions', params ?? {}] as const,
  transaction: (id: string) => ['transactions', 'detail', id] as const,
  ledger: (params?: object) => ['ledger', params ?? {}] as const,
  recentRecipients: ['recent-recipients'] as const,
  notifications: (params?: object) => ['notifications', params ?? {}] as const,
  unread: ['notifications', 'unread'] as const,
  sessions: ['sessions'] as const,
  admin: (...parts: unknown[]) => ['admin', ...parts] as const,
};

/** Everything that depends on a balance; invalidated when the server says it changed. */
export const moneyKeys = [['wallet'], ['dashboard'], ['transactions'], ['ledger'], ['recent-recipients']];
