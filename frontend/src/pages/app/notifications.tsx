import { useState } from 'react';
import { useNavigate } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, Bell, CheckCheck, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { notificationApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import type { Notification } from '../../api/types';
import { PageHeader } from '../../components/layout/shell';
import { Button, Card } from '../../components/ui/primitives';
import { EmptyState, ErrorState, LoadingRows, Pagination } from '../../components/ui/feedback';
import { cn, timeAgo } from '../../lib/utils';

const ICONS: Record<string, typeof Bell> = {
  MONEY_RECEIVED: ArrowDownLeft,
  DEPOSIT_RECEIVED: ArrowDownLeft,
  REFUND_RECEIVED: RotateCcw,
  MONEY_SENT: ArrowUpRight,
  WITHDRAWAL_COMPLETED: ArrowUpRight,
  REFUND_ISSUED: RotateCcw,
  TRANSFER_FAILED: XCircle,
  SECURITY_ALERT: ShieldAlert,
  ACCOUNT_ALERT: Bell,
};

export default function NotificationsPage() {
  const [status, setStatus] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(1);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = { page, limit: 20, status };
  const list = useQuery({ queryKey: qk.notifications(params), queryFn: () => notificationApi.list(params), placeholderData: keepPreviousData });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['notifications'] });
  const markRead = useMutation({ mutationFn: notificationApi.markRead, onSuccess: refresh });
  const markAll = useMutation({ mutationFn: notificationApi.markAllRead, onSuccess: refresh });

  const open = (n: Notification) => {
    if (!n.isRead) markRead.mutate(n.id);
    const txId = n.data.transactionId as string | undefined;
    if (txId) navigate(`/app/transactions/${txId}`);
  };

  return (
    <>
      <PageHeader
        title="Notifications"
        description="Delivered in real time and kept for when you are offline."
        actions={
          <Button variant="secondary" icon={<CheckCheck className="size-4" />} loading={markAll.isPending} onClick={() => markAll.mutate()}>
            Mark all as read
          </Button>
        }
      />
      <div className="mb-4 flex gap-2" role="tablist" aria-label="Filter notifications">
        {(['all', 'unread'] as const).map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={status === s}
            onClick={() => {
              setStatus(s);
              setPage(1);
            }}
            className={cn('rounded-full px-4 py-1.5 text-sm font-medium', status === s ? 'bg-brand-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800')}
          >
            {s === 'all' ? 'All' : 'Unread'}
          </button>
        ))}
      </div>
      <Card>
        {list.isLoading ? (
          <LoadingRows />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : list.data!.items.length === 0 ? (
          <EmptyState title={status === 'unread' ? 'You’re all caught up' : 'No notifications yet'} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {list.data!.items.map((n) => {
              const Icon = ICONS[n.type] ?? Bell;
              return (
                <li key={n.id}>
                  <button onClick={() => open(n)} className={cn('flex w-full items-start gap-3 px-5 py-4 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50', !n.isRead && 'bg-brand-50/50 dark:bg-brand-900/10')}>
                    <span className={cn('mt-0.5 grid size-9 shrink-0 place-items-center rounded-full', n.type === 'SECURITY_ALERT' || n.type === 'TRANSFER_FAILED' ? 'bg-rose-100 text-rose-600 dark:bg-rose-900/40' : 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200')}>
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className={cn('text-sm', !n.isRead && 'font-semibold')}>{n.title}</span>
                        {!n.isRead && <span className="size-2 rounded-full bg-brand-600" aria-label="Unread" />}
                      </span>
                      <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{n.message}</span>
                    </span>
                    <time className="shrink-0 text-xs text-slate-500" dateTime={n.createdAt}>
                      {timeAgo(n.createdAt)}
                    </time>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <Pagination meta={list.data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}
