import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, ArrowLeftRight, BadgeCheck, Snowflake, Users } from 'lucide-react';
import { adminApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Card, CardHeader, Select, Skeleton } from '../../components/ui/primitives';
import { ErrorState } from '../../components/ui/feedback';
import { StatCard } from '../../components/domain/money';
import { compactMinor, formatMinor } from '../../lib/money';
import { formatDateTime } from '../../lib/utils';

const axis = { tick: { fontSize: 11 }, stroke: '#94a3b8' };

function ChartCard({ title, description, children }: { title: string; description?: string; children: React.ReactElement }) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <div className="h-64 p-4">
        <ResponsiveContainer width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      </div>
    </Card>
  );
}

export default function AdminOverviewPage() {
  const [days, setDays] = useState(30);
  const dash = useQuery({ queryKey: qk.admin('dashboard'), queryFn: adminApi.dashboard, refetchInterval: 30_000 });
  const analytics = useQuery({ queryKey: qk.admin('analytics', days), queryFn: () => adminApi.analytics(days) });
  if (dash.isError) return <ErrorState error={dash.error} onRetry={() => dash.refetch()} />;
  const d = dash.data;
  const series = (analytics.data?.daily ?? []).map((x) => ({ ...x, date: x.day.slice(5), volume: x.transferVolume.INR ?? 0 }));

  return (
    <>
      <PageHeader
        title="Overview"
        description={d ? `Updated ${formatDateTime(d.generatedAt)}` : 'Platform health at a glance'}
        actions={
          <Select aria-label="Chart range" value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </Select>
        }
      />
      {d && d.lastReconciliation && !d.lastReconciliation.healthy && (
        <div className="mb-6">
          <Alert tone="danger" title="Reconciliation found discrepancies">
            {d.lastReconciliation.summary.discrepancyCount} issue(s) in the latest run. <Link className="font-medium underline" to={`/admin/reconciliation/${d.lastReconciliation.id}`}>Review report</Link>
          </Alert>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {d ? (
          <>
            <StatCard label="Users" value={String(d.users.total)} hint={`${d.users.active} active · ${d.users.suspended} suspended · +${d.users.newToday} today`} icon={<Users className="size-4" />} tone="brand" />
            <StatCard label="Transfers" value={String(d.transfers.total)} hint={`${d.transfers.completed} completed · ${d.transfers.failed} failed`} icon={<ArrowLeftRight className="size-4" />} />
            <StatCard label="Simulated volume (INR)" value={formatMinor(d.simulatedVolume.INR ?? 0, 'INR')} hint={d.simulatedVolume.USD ? `USD ${formatMinor(d.simulatedVolume.USD, 'USD')}` : 'Completed transfers'} icon={<BadgeCheck className="size-4" />} tone="success" />
            <StatCard label="Open risk flags" value={String(d.suspiciousActivity.open)} hint={`${d.suspiciousActivity.bySeverity.HIGH ?? 0} high · ${d.wallets.frozen} frozen wallets`} icon={d.suspiciousActivity.open ? <AlertTriangle className="size-4" /> : <Snowflake className="size-4" />} tone={d.suspiciousActivity.open ? 'danger' : 'neutral'} />
          </>
        ) : (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)
        )}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <ChartCard title="Daily transfer volume" description="Completed transfers, INR">
          <BarChart data={series}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="date" {...axis} />
            <YAxis tickFormatter={(v: number) => compactMinor(v, 'INR')} width={64} {...axis} />
            <Tooltip formatter={(v) => formatMinor(Number(v), 'INR')} />
            <Bar dataKey="volume" name="Volume" fill="#6366f1" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartCard>
        <ChartCard title="Successful vs failed transfers">
          <BarChart data={series}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="date" {...axis} />
            <YAxis allowDecimals={false} width={40} {...axis} />
            <Tooltip />
            <Legend />
            <Bar dataKey="transfersCompleted" name="Completed" stackId="t" fill="#10b981" />
            <Bar dataKey="transfersFailed" name="Failed" stackId="t" fill="#f43f5e" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartCard>
        <ChartCard title="User growth" description="Total registered users">
          <LineChart data={series}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="date" {...axis} />
            <YAxis allowDecimals={false} width={40} {...axis} />
            <Tooltip />
            <Line type="monotone" dataKey="totalUsers" name="Users" stroke="#6366f1" strokeWidth={2} dot={false} />
          </LineChart>
        </ChartCard>
        <ChartCard title="Suspicious activity" description="Risk flags raised per day">
          <BarChart data={series}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="date" {...axis} />
            <YAxis allowDecimals={false} width={40} {...axis} />
            <Tooltip />
            <Bar dataKey="riskFlagsRaised" name="Flags" fill="#f59e0b" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartCard>
      </div>
      {d && (
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          <StatCard label="Outbox backlog" value={String(d.outbox.backlog)} hint={`${d.outbox.counts.FAILED ?? 0} dead · oldest ${d.outbox.oldestPendingSeconds}s`} />
          <StatCard label="Transfers today" value={String(d.transfers.today.completed)} hint={`${d.transfers.today.failed} failed today`} />
          <StatCard label="Last reconciliation" value={d.lastReconciliation ? (d.lastReconciliation.healthy ? 'Healthy' : 'Issues found') : 'Not run yet'} hint={d.lastReconciliation ? formatDateTime(d.lastReconciliation.completedAt) : undefined} />
        </div>
      )}
    </>
  );
}
