import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownLeft, ArrowUpRight, Send, TrendingUp, Wallet as WalletIcon } from 'lucide-react';
import { transferApi, walletApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Button, Card, CardHeader, Skeleton } from '../../components/ui/primitives';
import { EmptyState, ErrorState, LoadingRows } from '../../components/ui/feedback';
import { StatCard, TransactionRow } from '../../components/domain/money';
import { compactMinor, formatMinor } from '../../lib/money';
import { useAuth } from '../../providers/auth';

export default function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const dashboard = useQuery({ queryKey: qk.dashboard, queryFn: walletApi.dashboard });
  const recipients = useQuery({ queryKey: qk.recentRecipients, queryFn: transferApi.recentRecipients });

  if (dashboard.isError) return <ErrorState error={dashboard.error} onRetry={() => dashboard.refetch()} />;
  const d = dashboard.data;
  const currency = d?.wallet.currency ?? 'INR';

  return (
    <>
      <PageHeader
        title={`Hello, ${user?.fullName.split(' ')[0] ?? 'there'}`}
        description="Your simulated wallet at a glance."
        actions={
          <Button icon={<Send className="size-4" />} onClick={() => navigate('/app/send')}>
            Send money
          </Button>
        }
      />
      {d?.wallet.status === 'FROZEN' && (
        <div className="mb-6">
          <Alert tone="danger" title="Your wallet is frozen">
            Sending and receiving are disabled. Reason: {d.wallet.frozenReason ?? 'under review'}.
          </Alert>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {d ? (
          <>
            <div className="rounded-xl bg-gradient-to-br from-brand-600 to-brand-900 p-5 text-white shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-sm text-brand-100">Available balance</p>
                <WalletIcon className="size-5 text-brand-200" aria-hidden />
              </div>
              <p className="tabular mt-2 text-3xl font-semibold tracking-tight">{formatMinor(d.wallet.balance, currency)}</p>
              <p className="mt-1 text-xs text-brand-200">{currency} · live from the ledger-backed wallet</p>
            </div>
            <StatCard label="Total received" value={formatMinor(d.stats.totals.incoming, currency)} hint={`${d.stats.totals.incomingCount} incoming`} icon={<ArrowDownLeft className="size-4" />} tone="success" />
            <StatCard label="Total sent" value={formatMinor(d.stats.totals.outgoing, currency)} hint={`${d.stats.totals.outgoingCount} outgoing`} icon={<ArrowUpRight className="size-4" />} tone="brand" />
            <StatCard
              label="Last 30 days (net)"
              value={formatMinor(d.stats.last30Days.incoming - d.stats.last30Days.outgoing, currency, { sign: true })}
              hint={`${formatMinor(d.stats.last30Days.incoming, currency)} in · ${formatMinor(d.stats.last30Days.outgoing, currency)} out`}
              icon={<TrendingUp className="size-4" />}
            />
          </>
        ) : (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-32" />)
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Activity" description="Completed money in and out, last 30 days" />
          <div className="h-72 p-4">
            {d ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={d.stats.daily} margin={{ left: 8, right: 8, top: 8 }}>
                  <defs>
                    <linearGradient id="in" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="out" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="#6366f1" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#6366f1" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="currentColor" className="text-slate-200 dark:text-slate-800" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(v: string) => v.slice(5)} tick={{ fontSize: 11 }} stroke="#94a3b8" interval="preserveStartEnd" />
                  <YAxis tickFormatter={(v: number) => compactMinor(v, currency)} tick={{ fontSize: 11 }} stroke="#94a3b8" width={64} />
                  <Tooltip formatter={(v) => formatMinor(Number(v), currency)} labelClassName="text-slate-900" />
                  <Area type="monotone" dataKey="incoming" name="Received" stroke="#10b981" fill="url(#in)" strokeWidth={2} />
                  <Area type="monotone" dataKey="outgoing" name="Sent" stroke="#6366f1" fill="url(#out)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <Skeleton className="h-full w-full" />
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Quick transfer" description="Send again to someone you paid recently" />
          <div className="p-4">
            {recipients.isLoading ? (
              <LoadingRows rows={3} />
            ) : recipients.data?.length ? (
              <ul className="space-y-2">
                {recipients.data.map((r) => (
                  <li key={r.walletId}>
                    <Link
                      to={`/app/send?walletId=${r.walletId}&name=${encodeURIComponent(r.name)}`}
                      className="flex items-center gap-3 rounded-lg border border-slate-200 p-3 hover:border-brand-300 hover:bg-brand-50/50 dark:border-slate-800 dark:hover:bg-slate-800"
                    >
                      <span className="grid size-9 place-items-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700 dark:bg-brand-900/40 dark:text-brand-200">
                        {r.name.slice(0, 1)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{r.name}</span>
                        <span className="text-xs text-slate-500">{r.transfers} transfer(s)</span>
                      </span>
                      <Send className="size-4 text-slate-400" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No recent recipients" description="Your first transfer will appear here." action={<Link className="text-sm font-medium text-brand-600" to="/app/send">Send money</Link>} />
            )}
          </div>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader
          title="Recent transactions"
          action={
            <Link to="/app/transactions" className="text-sm font-medium text-brand-600">
              View all
            </Link>
          }
        />
        {!d ? (
          <LoadingRows />
        ) : d.stats.recentTransactions.length === 0 ? (
          <EmptyState title="No transactions yet" description="Add simulated funds from the Wallet page, then send money to another user." />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {d.stats.recentTransactions.map((tx) => (
              <TransactionRow key={tx.id} tx={tx} onClick={() => navigate(`/app/transactions/${tx.id}`)} />
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
