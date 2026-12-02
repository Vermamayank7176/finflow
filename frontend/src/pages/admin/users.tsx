import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { ApiError } from '../../api/client';
import { adminApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import { ROLE_LABEL, isSuperAdmin, type AdminUser } from '../../api/types';
import { useAuth } from '../../providers/auth';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select } from '../../components/ui/primitives';
import { DataTable } from '../../components/ui/data-table';
import { ErrorState, LoadingRows, Modal } from '../../components/ui/feedback';
import { useToast } from '../../components/ui/toast';
import { TransactionRow } from '../../components/domain/money';
import { formatMinor, parseMajorToMinor } from '../../lib/money';
import { formatDate, formatDateTime } from '../../lib/utils';
import { useListParams } from '../../lib/use-list-params';

export const statusTone = (s: string) => (s === 'ACTIVE' ? 'success' : s === 'SUSPENDED' || s === 'FROZEN' ? 'warning' : 'danger') as 'success' | 'warning' | 'danger';

export function AdminUsersPage() {
  const lp = useListParams();
  const navigate = useNavigate();
  const [search, setSearch] = useState(lp.get('search'));
  const params = lp.query(['search', 'status', 'role', 'sortBy', 'sortOrder']);
  const users = useQuery({ queryKey: qk.admin('users', params), queryFn: () => adminApi.users(params), placeholderData: keepPreviousData });

  return (
    <>
      <PageHeader title="Users" description="Search, inspect and manage accounts." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-4 dark:border-slate-800">
          <form className="flex gap-2 sm:col-span-2" onSubmit={(e) => { e.preventDefault(); lp.set('search', search.trim()); }}>
            <Input aria-label="Search users" placeholder="Name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
            <Button type="submit" variant="secondary" aria-label="Search" icon={<Search className="size-4" />} />
          </form>
          <Select aria-label="Status" value={lp.get('status')} onChange={(e) => lp.set('status', e.target.value)}>
            <option value="">All statuses</option>
            <option>ACTIVE</option>
            <option>SUSPENDED</option>
            <option>CLOSED</option>
          </Select>
          <Select aria-label="Role" value={lp.get('role')} onChange={(e) => lp.set('role', e.target.value)}>
            <option value="">All roles</option>
            <option value="USER">User</option>
            <option value="ADMIN">Admin</option>
            <option value="SUPER_ADMIN">Super Admin</option>
          </Select>
        </div>
        <DataTable<AdminUser>
          loading={users.isLoading}
          error={users.error}
          onRetry={() => users.refetch()}
          rows={users.data?.items}
          pagination={users.data?.pagination}
          onPage={(p) => lp.set('page', String(p))}
          onRowClick={(u) => navigate(`/admin/users/${u.id}`)}
          columns={[
            { header: 'User', cell: (u) => (<><p className="font-medium">{u.fullName}</p><p className="text-xs text-slate-500">{u.email}</p></>) },
            { header: 'Role', cell: (u) => <Badge tone={u.role === 'USER' ? 'neutral' : 'brand'}>{ROLE_LABEL[u.role]}</Badge> },
            { header: 'Status', cell: (u) => <Badge tone={statusTone(u.status)}>{u.status}</Badge> },
            { header: 'Balance', className: 'text-right', cell: (u) => (u.wallet ? <span className="tabular">{formatMinor(u.wallet.balance, u.wallet.currency)}</span> : '—') },
            { header: 'Joined', cell: (u) => formatDate(u.createdAt) },
            { header: 'Last sign-in', cell: (u) => formatDateTime(u.lastLoginAt) },
          ]}
        />
      </Card>
    </>
  );
}

function StatusDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const [status, setStatus] = useState(user.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE');
  const [reason, setReason] = useState('');
  const toast = useToast();
  const queryClient = useQueryClient();
  const m = useMutation({
    mutationFn: () => adminApi.setUserStatus(user.id, status, reason),
    onSuccess: () => {
      toast.success(`User is now ${status}`);
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title={`Change status — ${user.fullName}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={status === 'ACTIVE' ? 'success' : 'danger'} loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>Apply</Button></>}>
      <div className="space-y-4">
        {m.isError && <Alert tone="danger">{m.error instanceof ApiError ? m.error.message : 'Failed'}</Alert>}
        <Field label="New status" htmlFor="new-status">
          <Select id="new-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            {['ACTIVE', 'SUSPENDED', 'CLOSED'].filter((s) => s !== user.status).map((s) => (<option key={s}>{s}</option>))}
          </Select>
        </Field>
        <Field label="Reason (audited)" htmlFor="status-reason">
          <Input id="status-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        </Field>
        {status !== 'ACTIVE' && <Alert tone="warning">All sessions are revoked immediately and the user is signed out everywhere.</Alert>}
      </div>
    </Modal>
  );
}

function RoleDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const next = user.role === 'ADMIN' ? 'USER' : 'ADMIN';
  const [reason, setReason] = useState('');
  const toast = useToast();
  const queryClient = useQueryClient();
  const m = useMutation({
    mutationFn: () => adminApi.setUserRole(user.id, next, reason),
    onSuccess: () => {
      toast.success(next === 'ADMIN' ? 'Promoted to Admin' : 'Admin access removed');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title={next === 'ADMIN' ? `Make ${user.fullName} an Admin` : `Remove admin access — ${user.fullName}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={next === 'ADMIN' ? 'primary' : 'danger'} loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>{next === 'ADMIN' ? 'Promote' : 'Demote'}</Button></>}>
      <div className="space-y-4">
        {m.isError && <Alert tone="danger">{m.error instanceof ApiError ? m.error.message : 'Failed'}</Alert>}
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {next === 'ADMIN'
            ? 'Admins can manage users and wallets, review risk and run reconciliation. Only a Super Admin can change roles, global limits and approve corrections.'
            : 'The user loses access to the admin console on their very next request.'}
        </p>
        <Field label="Reason (audited)" htmlFor="role-reason"><Input id="role-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
      </div>
    </Modal>
  );
}

function LimitsDialog({ user, currency, onClose }: { user: AdminUser; currency: string; onClose: () => void }) {
  const o = user.limitsOverride ?? {};
  const toMajor = (v?: number | null) => (v ? formatMinor(v, currency, { symbol: false }).replace(/,/g, '') : '');
  const [max, setMax] = useState(toMajor(o.maxTransferAmount));
  const [daily, setDaily] = useState(toMajor(o.dailyAmountLimit));
  const [count, setCount] = useState(o.dailyCountLimit ? String(o.dailyCountLimit) : '');
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();
  const m = useMutation({
    mutationFn: (limits: AdminUser['limitsOverride']) => adminApi.setUserLimits(user.id, limits),
    onSuccess: () => {
      toast.success('Limits updated');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : 'Failed'),
  });
  const save = (clear = false) => {
    setError(null);
    try {
      if (clear) return m.mutate(null);
      m.mutate({
        maxTransferAmount: max ? parseMajorToMinor(max, currency) : null,
        dailyAmountLimit: daily ? parseMajorToMinor(daily, currency) : null,
        dailyCountLimit: count ? Number.parseInt(count, 10) : null,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal open onClose={onClose} title="Per-user limits" footer={<><Button variant="ghost" onClick={() => save(true)}>Clear overrides</Button><Button loading={m.isPending} onClick={() => save()}>Save</Button></>}>
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <p className="text-sm text-slate-500">Leave a field empty to use the global limit. The strictest of global, user and new-account limits applies.</p>
        <Field label={`Max per transfer (${currency})`} htmlFor="lim-max"><Input id="lim-max" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} /></Field>
        <Field label={`Daily amount (${currency})`} htmlFor="lim-daily"><Input id="lim-daily" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} /></Field>
        <Field label="Daily transfer count" htmlFor="lim-count"><Input id="lim-count" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
    </Modal>
  );
}

export function AdminUserDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const detail = useQuery({ queryKey: qk.admin('user', id), queryFn: () => adminApi.user(id) });
  const { user: me } = useAuth();
  const [dialog, setDialog] = useState<'status' | 'limits' | 'role' | null>(null);
  if (detail.isLoading) return <LoadingRows rows={6} />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} />;
  const { user, wallet, activeSessions, effectiveLimits, openRiskFlags, recentTransactions } = detail.data!;
  const c = wallet?.currency ?? 'INR';

  return (
    <>
      <Link to="/admin/users" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900 dark:hover:text-white"><ArrowLeft className="size-4" aria-hidden /> Users</Link>
      <PageHeader
        title={user.fullName}
        description={user.email}
        actions={
          <>
            {isSuperAdmin(me?.role) && user.role !== 'SUPER_ADMIN' && user.id !== me?.id && user.status === 'ACTIVE' && (
              <Button variant="secondary" onClick={() => setDialog('role')}>{user.role === 'ADMIN' ? 'Remove admin access' : 'Make admin'}</Button>
            )}
            <Button variant="secondary" onClick={() => setDialog('limits')}>Edit limits</Button>
            <Button
              variant={user.status === 'ACTIVE' ? 'danger' : 'success'}
              onClick={() => setDialog('status')}
              disabled={user.status === 'CLOSED' || user.role === 'SUPER_ADMIN' || (user.role === 'ADMIN' && !isSuperAdmin(me?.role)) || user.id === me?.id}
              title={user.role !== 'USER' && !isSuperAdmin(me?.role) ? 'Only a Super Admin can change an administrator' : undefined}
            >
              {user.status === 'ACTIVE' ? 'Suspend / close' : 'Change status'}
            </Button>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader title="Account" />
          <dl className="space-y-2.5 p-5 text-sm">
            {[
              ['Status', <Badge key="s" tone={statusTone(user.status)}>{user.status}</Badge>],
              ['Status reason', user.statusReason ?? '—'],
              ['Role', ROLE_LABEL[user.role]],
              ['Active sessions', activeSessions],
              ['Failed logins', user.failedLoginAttempts],
              ['Locked until', formatDateTime(user.lockedUntil)],
              ['Joined', formatDate(user.createdAt)],
              ['Last sign-in', formatDateTime(user.lastLoginAt)],
            ].map(([k, v]) => (<div key={String(k)} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right">{v}</dd></div>))}
          </dl>
        </Card>
        <Card>
          <CardHeader title="Wallet" action={wallet && <Link className="text-sm text-brand-600" to={`/admin/wallets?search=${encodeURIComponent(user.email)}`}>Manage</Link>} />
          {wallet ? (
            <div className="space-y-2.5 p-5 text-sm">
              <p className="tabular text-2xl font-semibold">{formatMinor(wallet.balance, c)}</p>
              <p><Badge tone={statusTone(wallet.status)}>{wallet.status}</Badge> <span className="text-xs text-slate-500">v{wallet.version}</span></p>
              {wallet.frozenReason && <p className="text-slate-500">Frozen: {wallet.frozenReason}</p>}
              <p className="font-mono text-xs text-slate-500">{wallet.id}</p>
            </div>
          ) : <p className="p-5 text-sm text-slate-500">No wallet</p>}
        </Card>
        <Card>
          <CardHeader title="Effective limits" description={effectiveLimits.newAccount ? 'New-account restrictions apply' : undefined} />
          <dl className="space-y-2.5 p-5 text-sm">
            <div className="flex justify-between"><dt className="text-slate-500">Per transfer</dt><dd className="tabular">{formatMinor(effectiveLimits.maxAmount, c)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Daily amount</dt><dd className="tabular">{formatMinor(effectiveLimits.dailyAmountLimit, c)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Daily count</dt><dd className="tabular">{effectiveLimits.dailyCountLimit}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Override</dt><dd>{user.limitsOverride ? 'Yes' : 'No'}</dd></div>
          </dl>
        </Card>
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Recent transactions" />
          {recentTransactions.length ? (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">{recentTransactions.map((t) => <TransactionRow key={t.id} tx={t} onClick={() => navigate(`/admin/transactions/${t.id}`)} />)}</ul>
          ) : <p className="p-5 text-sm text-slate-500">No transactions</p>}
        </Card>
        <Card>
          <CardHeader title="Open risk flags" action={<Link className="text-sm text-brand-600" to={`/admin/risk?userId=${user.id}`}>All flags</Link>} />
          {openRiskFlags.length ? (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {openRiskFlags.map((f) => (<li key={f.id} className="flex items-center justify-between gap-3 px-5 py-3"><span>{f.rule.replace(/_/g, ' ')}<span className="block text-xs text-slate-500">{f.description}</span></span><Badge tone={f.severity === 'HIGH' ? 'danger' : f.severity === 'MEDIUM' ? 'warning' : 'neutral'}>{f.severity}</Badge></li>))}
            </ul>
          ) : <p className="p-5 text-sm text-slate-500">No open flags</p>}
        </Card>
      </div>
      {dialog === 'status' && <StatusDialog user={user} onClose={() => setDialog(null)} />}
      {dialog === 'limits' && <LimitsDialog user={user} currency={c} onClose={() => setDialog(null)} />}
      {dialog === 'role' && <RoleDialog user={user} onClose={() => setDialog(null)} />}
    </>
  );
}
