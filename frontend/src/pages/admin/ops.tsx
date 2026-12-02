import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BadgeCheck, Play, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { ApiError } from '../../api/client';
import { adminApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import { isSuperAdmin, type AuditLog, type LedgerEntry, type ReconciliationReport, type RiskFlag, type TransferLimits } from '../../api/types';
import { useAuth } from '../../providers/auth';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select } from '../../components/ui/primitives';
import { DataTable } from '../../components/ui/data-table';
import { ErrorState, LoadingRows, Modal } from '../../components/ui/feedback';
import { useToast } from '../../components/ui/toast';
import { TYPE_LABEL } from '../../components/domain/money';
import { formatMinor, parseMajorToMinor } from '../../lib/money';
import { formatDateTime, humanize, timeAgo } from '../../lib/utils';
import { useListParams } from '../../lib/use-list-params';

const sevTone = (s: string) => (s === 'HIGH' || s === 'CRITICAL' ? 'danger' : s === 'MEDIUM' ? 'warning' : 'neutral') as 'danger' | 'warning' | 'neutral';

// ------------------------------------------------------------------ ledger
export function AdminLedgerPage() {
  const lp = useListParams();
  const [walletId, setWalletId] = useState(lp.get('walletId'));
  const params = lp.query(['walletId', 'transactionId', 'direction', 'type'], 25);
  const ledger = useQuery({ queryKey: qk.admin('ledger', params), queryFn: () => adminApi.ledger(params), placeholderData: keepPreviousData });
  return (
    <>
      <PageHeader title="Ledger" description="Immutable double-entry postings across all wallets (including the simulated settlement wallet)." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-4 dark:border-slate-800">
          <form className="flex gap-2 sm:col-span-2" onSubmit={(e) => { e.preventDefault(); lp.set('walletId', walletId.trim()); }}>
            <Input aria-label="Wallet id" placeholder="Filter by wallet id" value={walletId} onChange={(e) => setWalletId(e.target.value)} />
            <Button type="submit" variant="secondary" aria-label="Filter" icon={<Search className="size-4" />} />
          </form>
          <Select aria-label="Direction" value={lp.get('direction')} onChange={(e) => lp.set('direction', e.target.value)}><option value="">Debits & credits</option><option>DEBIT</option><option>CREDIT</option></Select>
          <Select aria-label="Type" value={lp.get('type')} onChange={(e) => lp.set('type', e.target.value)}><option value="">All types</option>{Object.entries(TYPE_LABEL).map(([v, l]) => (<option key={v} value={v}>{l}</option>))}</Select>
        </div>
        <DataTable<LedgerEntry>
          loading={ledger.isLoading} error={ledger.error} onRetry={() => ledger.refetch()} rows={ledger.data?.items} pagination={ledger.data?.pagination} onPage={(p) => lp.set('page', String(p))}
          columns={[
            { header: 'Time', cell: (e) => <span className="whitespace-nowrap">{formatDateTime(e.createdAt)}</span> },
            { header: 'Transaction', cell: (e) => <Link className="font-mono text-xs text-brand-600" to={`/admin/transactions/${e.transactionId}`}>{e.transactionReference}</Link> },
            { header: 'Wallet · seq', cell: (e) => <span className="font-mono text-xs">{e.walletId.slice(-8)} · #{e.sequence}</span> },
            { header: 'Direction', cell: (e) => <Badge tone={e.direction === 'CREDIT' ? 'success' : 'neutral'}>{e.direction}</Badge> },
            { header: 'Amount', className: 'text-right', cell: (e) => <span className="tabular">{e.amountFormatted}</span> },
            { header: 'Balance after', className: 'text-right', cell: (e) => <span className="tabular">{e.balanceAfterFormatted}</span> },
          ]}
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ risk
export function AdminRiskPage() {
  const lp = useListParams({ status: 'OPEN' });
  const [review, setReview] = useState<RiskFlag | null>(null);
  const [status, setStatus] = useState('RESOLVED');
  const [note, setNote] = useState('');
  const toast = useToast();
  const queryClient = useQueryClient();
  const params = lp.query(['status', 'severity', 'rule', 'userId']);
  const flags = useQuery({ queryKey: qk.admin('risk', params), queryFn: () => adminApi.riskFlags(params), placeholderData: keepPreviousData });
  const m = useMutation({
    mutationFn: () => adminApi.reviewFlag(review!.id, status, note || undefined),
    onSuccess: () => { toast.success('Flag updated'); setReview(null); setNote(''); void queryClient.invalidateQueries({ queryKey: qk.admin('risk') }); },
  });
  return (
    <>
      <PageHeader title="Risk management" description="Flags raised asynchronously by simulated risk heuristics. Review, resolve or dismiss." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-3 dark:border-slate-800">
          <Select aria-label="Status" value={lp.get('status')} onChange={(e) => lp.set('status', e.target.value)}>{['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'].map((s) => (<option key={s}>{s}</option>))}</Select>
          <Select aria-label="Severity" value={lp.get('severity')} onChange={(e) => lp.set('severity', e.target.value)}><option value="">All severities</option><option>HIGH</option><option>MEDIUM</option><option>LOW</option></Select>
          <Select aria-label="Rule" value={lp.get('rule')} onChange={(e) => lp.set('rule', e.target.value)}><option value="">All rules</option>{['LARGE_TRANSFER', 'HIGH_VELOCITY', 'REPEATED_FAILED_TRANSFERS', 'REPEATED_RECIPIENT', 'NEW_ACCOUNT_HIGH_VALUE', 'RAPID_PASS_THROUGH', 'UNUSUAL_AMOUNT'].map((r) => (<option key={r} value={r}>{humanize(r)}</option>))}</Select>
        </div>
        <DataTable<RiskFlag>
          loading={flags.isLoading} error={flags.error} onRetry={() => flags.refetch()} rows={flags.data?.items} pagination={flags.data?.pagination} onPage={(p) => lp.set('page', String(p))} emptyTitle="No flags in this view"
          columns={[
            { header: 'Rule', cell: (f) => (<><p className="font-medium">{humanize(f.rule)}</p><p className="text-xs text-slate-500">{f.description}</p></>) },
            { header: 'Severity', cell: (f) => <Badge tone={sevTone(f.severity)}>{f.severity}</Badge> },
            { header: 'User', cell: (f) => <Link className="font-mono text-xs text-brand-600" to={`/admin/users/${f.userId}`}>{f.userId.slice(-8)}</Link> },
            { header: 'Transaction', cell: (f) => (f.transactionId ? <Link className="font-mono text-xs text-brand-600" to={`/admin/transactions/${f.transactionId}`}>{f.transactionId.slice(-8)}</Link> : '—') },
            { header: 'Raised', cell: (f) => timeAgo(f.createdAt) },
            { header: 'Status', cell: (f) => (<><Badge>{f.status}</Badge>{f.resolutionNote && <span className="block text-xs text-slate-500">{f.resolutionNote}</span>}</>) },
            { header: '', cell: (f) => (['OPEN', 'UNDER_REVIEW'].includes(f.status) ? <Button size="sm" variant="secondary" onClick={() => setReview(f)}>Review</Button> : null) },
          ]}
        />
      </Card>
      {review && (
        <Modal open onClose={() => setReview(null)} title={`Review: ${humanize(review.rule)}`} footer={<><Button variant="secondary" onClick={() => setReview(null)}>Cancel</Button><Button loading={m.isPending} onClick={() => m.mutate()}>Save</Button></>}>
          <div className="space-y-4">
            {m.isError && <Alert tone="danger">{m.error instanceof ApiError ? m.error.message : 'Failed'}</Alert>}
            <pre className="max-h-40 overflow-auto rounded bg-slate-100 p-3 text-xs dark:bg-slate-800">{JSON.stringify(review.evidence, null, 2)}</pre>
            <Field label="Decision" htmlFor="flag-status"><Select id="flag-status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="UNDER_REVIEW">Under review</option><option value="RESOLVED">Resolved</option><option value="DISMISSED">Dismissed (false positive)</option></Select></Field>
            <Field label="Note (audited)" htmlFor="flag-note"><Input id="flag-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
          </div>
        </Modal>
      )}
    </>
  );
}

// ------------------------------------------------------------------ audit
export function AdminAuditPage() {
  const lp = useListParams();
  const [target, setTarget] = useState(lp.get('targetId'));
  const params = lp.query(['action', 'outcome', 'targetId', 'actorId'], 30);
  const logs = useQuery({ queryKey: qk.admin('audit', params), queryFn: () => adminApi.auditLogs(params), placeholderData: keepPreviousData });
  const actions = ['LOGIN_SUCCESS', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'LOGOUT_ALL', 'PASSWORD_CHANGED', 'TRANSFER_COMPLETED', 'TRANSFER_FAILED', 'DEPOSIT_SIMULATED', 'WITHDRAWAL_SIMULATED', 'REFUND_SIMULATED', 'WALLET_FROZEN', 'WALLET_UNFROZEN', 'USER_STATUS_CHANGED', 'USER_LIMITS_UPDATED', 'TRANSFER_LIMITS_UPDATED', 'RISK_FLAG_REVIEWED', 'RECONCILIATION_RUN', 'WALLET_SNAPSHOT_RESYNCED', 'TOKEN_REFRESHED_REUSE_DETECTED'];
  return (
    <>
      <PageHeader title="Audit logs" description="Append-only record of security and financial events. Never editable." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-4 dark:border-slate-800">
          <Select aria-label="Action" value={lp.get('action')} onChange={(e) => lp.set('action', e.target.value)}><option value="">All actions</option>{actions.map((a) => (<option key={a} value={a}>{humanize(a)}</option>))}</Select>
          <Select aria-label="Outcome" value={lp.get('outcome')} onChange={(e) => lp.set('outcome', e.target.value)}><option value="">Any outcome</option><option>SUCCESS</option><option>FAILURE</option></Select>
          <form className="flex gap-2 sm:col-span-2" onSubmit={(e) => { e.preventDefault(); lp.set('targetId', target.trim()); }}>
            <Input aria-label="Target id" placeholder="Target id (user, wallet, transaction…)" value={target} onChange={(e) => setTarget(e.target.value)} />
            <Button type="submit" variant="secondary" aria-label="Filter" icon={<Search className="size-4" />} />
          </form>
        </div>
        <DataTable<AuditLog>
          loading={logs.isLoading} error={logs.error} onRetry={() => logs.refetch()} rows={logs.data?.items} pagination={logs.data?.pagination} onPage={(p) => lp.set('page', String(p))}
          columns={[
            { header: 'Time', cell: (a) => <span className="whitespace-nowrap">{formatDateTime(a.createdAt)}</span> },
            { header: 'Action', cell: (a) => (<><p className="font-medium">{humanize(a.action)}</p><Badge tone={a.outcome === 'SUCCESS' ? 'success' : 'danger'}>{a.outcome}</Badge></>) },
            { header: 'Actor', cell: (a) => (<><p>{a.actorName ?? (a.actorId ? a.actorId.slice(-8) : '—')}</p><p className="text-xs text-slate-500">{a.actorRole}</p></>) },
            { header: 'Target', cell: (a) => <span className="font-mono text-xs">{a.targetType}{a.targetId ? `:${a.targetId.slice(-10)}` : ''}</span> },
            { header: 'Origin', cell: (a) => <span className="text-xs text-slate-500">{a.ip ?? '—'}</span> },
            { header: 'Details', cell: (a) => <code className="block max-w-xs truncate text-xs text-slate-500" title={JSON.stringify(a.metadata)}>{JSON.stringify(a.metadata)}</code> },
          ]}
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ reconciliation
function ReportSummary({ r }: { r: ReconciliationReport }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {r.healthy ? <Badge tone="success"><BadgeCheck className="size-3" /> Healthy</Badge> : <Badge tone="danger"><ShieldAlert className="size-3" /> {r.summary.discrepancyCount} discrepancies</Badge>}
      <span className="text-slate-500">{r.summary.walletsChecked} wallets · {r.summary.transactionsChecked} transactions · {r.summary.ledgerEntriesChecked} postings · {r.durationMs} ms</span>
    </div>
  );
}

export function AdminReconciliationPage() {
  const lp = useListParams();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [walletId, setWalletId] = useState(lp.get('wallet'));
  const params = lp.query(['scope']);
  const reports = useQuery({ queryKey: qk.admin('reconciliation', params), queryFn: () => adminApi.reports(params), placeholderData: keepPreviousData });
  const run = useMutation({
    mutationFn: adminApi.runReconciliation,
    onSuccess: (r) => { toast[r.healthy ? 'success' : 'error'](r.healthy ? 'Reconciliation passed' : 'Discrepancies found', `${r.summary.discrepancyCount} issue(s)`); void queryClient.invalidateQueries({ queryKey: qk.admin('reconciliation') }); navigate(`/admin/reconciliation/${r.id}`); },
  });
  const one = useMutation({ mutationFn: (id: string) => adminApi.reconcileWallet(id), onSuccess: (r) => navigate(`/admin/reconciliation/${r.id}`) });
  return (
    <>
      <PageHeader title="Reconciliation" description="Proves wallet snapshots equal the ledger and every transaction balances. Reports never modify financial data." actions={<Button icon={<Play className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>Run full reconciliation</Button>} />
      <Card className="mb-6 p-4">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (walletId.trim()) one.mutate(walletId.trim()); }}>
          <Field label="Reconcile one wallet" htmlFor="rec-wallet" className="min-w-64 flex-1"><Input id="rec-wallet" placeholder="Wallet id" value={walletId} onChange={(e) => setWalletId(e.target.value)} /></Field>
          <Button type="submit" variant="secondary" loading={one.isPending}>Check wallet</Button>
        </form>
        {one.isError && <div className="mt-3"><Alert tone="danger">{one.error instanceof ApiError ? one.error.message : 'Failed'}</Alert></div>}
      </Card>
      <Card>
        <CardHeader title="Reports" action={<Select aria-label="Scope" className="w-36" value={lp.get('scope')} onChange={(e) => lp.set('scope', e.target.value)}><option value="">All scopes</option><option>FULL</option><option>WALLET</option></Select>} />
        <DataTable<ReconciliationReport>
          loading={reports.isLoading} error={reports.error} onRetry={() => reports.refetch()} rows={reports.data?.items} pagination={reports.data?.pagination} onPage={(p) => lp.set('page', String(p))} onRowClick={(r) => navigate(`/admin/reconciliation/${r.id}`)} emptyTitle="No reconciliation runs yet"
          columns={[
            { header: 'Started', cell: (r) => <span className="whitespace-nowrap">{formatDateTime(r.startedAt)}</span> },
            { header: 'Scope', cell: (r) => (<><Badge>{r.scope}</Badge> {r.walletId && <span className="font-mono text-xs">{r.walletId.slice(-8)}</span>}</>) },
            { header: 'Trigger', cell: (r) => humanize(r.trigger) },
            { header: 'Result', cell: (r) => (r.status === 'COMPLETED' ? (r.healthy ? <Badge tone="success">Healthy</Badge> : <Badge tone="danger">{r.summary.discrepancyCount} issues</Badge>) : <Badge tone="warning">{r.status}</Badge>) },
            { header: 'Checked', cell: (r) => <span className="text-xs text-slate-500">{r.summary.walletsChecked ?? 0} wallets · {r.summary.transactionsChecked ?? 0} tx</span> },
          ]}
        />
      </Card>
    </>
  );
}

export function AdminReconciliationReportPage() {
  const { id = '' } = useParams();
  const report = useQuery({ queryKey: qk.admin('report', id), queryFn: () => adminApi.report(id) });
  const canCorrect = isSuperAdmin(useAuth().user?.role);
  const [resync, setResync] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const toast = useToast();
  const queryClient = useQueryClient();
  const fix = useMutation({
    mutationFn: () => adminApi.resync(resync!, reason),
    onSuccess: (r) => { toast.success('Snapshot re-derived from ledger', `Balance ${r.before} → ${r.after} (minor units)`); setResync(null); void queryClient.invalidateQueries({ queryKey: ['admin'] }); },
  });
  if (report.isLoading) return <LoadingRows rows={6} />;
  if (report.isError) return <ErrorState error={report.error} onRetry={() => report.refetch()} />;
  const r = report.data!;
  return (
    <>
      <Link to="/admin/reconciliation" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900 dark:hover:text-white"><ArrowLeft className="size-4" aria-hidden /> Reports</Link>
      <PageHeader title={`${r.scope === 'FULL' ? 'Full' : 'Wallet'} reconciliation`} description={`${humanize(r.trigger)} · ${formatDateTime(r.startedAt)}`} />
      <Card className="mb-6 p-5">
        <ReportSummary r={r} />
        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-3">
          <div><dt className="text-slate-500">Total debits</dt><dd className="tabular font-medium">{r.summary.totalDebits}</dd></div>
          <div><dt className="text-slate-500">Total credits</dt><dd className="tabular font-medium">{r.summary.totalCredits}</dd></div>
          <div><dt className="text-slate-500">Net by currency (must be 0)</dt><dd className="tabular font-medium">{Object.entries(r.summary.netByCurrency ?? {}).map(([c, v]) => `${c} ${v}`).join(' · ') || '—'}</dd></div>
        </dl>
      </Card>
      <Card>
        <CardHeader title="Discrepancies" description={r.discrepanciesTruncated ? 'Showing the first 500' : undefined} />
        {!r.discrepancies?.length ? (
          <p className="flex items-center gap-2 p-5 text-sm text-emerald-700 dark:text-emerald-400"><BadgeCheck className="size-4" aria-hidden /> No discrepancies — every snapshot matches its ledger and every transaction balances.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {r.discrepancies.map((d, i) => (
              <li key={i} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 text-sm">
                <div className="min-w-0">
                  <p className="font-medium"><Badge tone={sevTone(d.severity)}>{d.severity}</Badge> {humanize(d.type)}</p>
                  <p className="mt-1 text-slate-600 dark:text-slate-300">{d.message}</p>
                  <p className="mt-1 font-mono text-xs text-slate-500">{d.walletId && `wallet ${d.walletId} `}{d.transactionId && `tx ${d.transactionId} `}{d.expected !== undefined && `expected ${JSON.stringify(d.expected)} `}{d.actual !== undefined && `actual ${JSON.stringify(d.actual)}`}</p>
                </div>
                {d.type === 'BALANCE_MISMATCH' && d.walletId && (canCorrect
                  ? <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} onClick={() => setResync(d.walletId!)}>Resync snapshot</Button>
                  : <span className="text-xs text-slate-500">Correction requires a Super Admin</span>)}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Modal open={!!resync} onClose={() => setResync(null)} title="Controlled correction" footer={<><Button variant="secondary" onClick={() => setResync(null)}>Cancel</Button><Button variant="danger" loading={fix.isPending} disabled={reason.trim().length < 3} onClick={() => fix.mutate()}>Re-derive snapshot</Button></>}>
        <div className="space-y-4">
          {fix.isError && <Alert tone="danger">{fix.error instanceof ApiError ? fix.error.message : 'Failed'}</Alert>}
          <p className="text-sm text-slate-600 dark:text-slate-300">The ledger is authoritative. This sets wallet <span className="font-mono">{resync}</span>’s balance snapshot to Σ credits − Σ debits of its postings. Ledger entries and transactions are never modified. Refused if the postings themselves are inconsistent.</p>
          <Field label="Reason / incident reference (audited)" htmlFor="resync-reason"><Input id="resync-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
        </div>
      </Modal>
    </>
  );
}

// ------------------------------------------------------------------ system
export function AdminSystemPage() {
  const sys = useQuery({ queryKey: qk.admin('system'), queryFn: adminApi.system, refetchInterval: 15_000 });
  const toast = useToast();
  const queryClient = useQueryClient();
  const outbox = useQuery({ queryKey: qk.admin('outbox-failed'), queryFn: () => adminApi.outbox({ status: 'FAILED', limit: 20 }) });
  const requeue = useMutation({ mutationFn: adminApi.requeue, onSuccess: () => { toast.success('Event requeued'); void queryClient.invalidateQueries({ queryKey: ['admin'] }); } });
  if (sys.isLoading) return <LoadingRows rows={6} />;
  if (sys.isError) return <ErrorState error={sys.error} onRetry={() => sys.refetch()} />;
  const s = sys.data!;
  const tone = (st: string) => (st === 'up' ? 'success' : st === 'degraded' || st === 'disabled' ? 'warning' : 'danger') as 'success' | 'warning' | 'danger';
  return (
    <>
      <PageHeader title="System monitoring" description={`${s.process.hostname} · Node ${s.process.node} · up ${Math.round(s.process.uptimeSeconds / 60)} min · ${s.process.memoryMb.rss} MB RSS`} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Object.entries(s.health.components).map(([name, c]) => (
          <Card key={name} className="p-5">
            <p className="flex items-center justify-between text-sm font-medium">{name}<Badge tone={tone(c.status)}>{c.status}</Badge></p>
            <p className="mt-2 text-xs text-slate-500">{c.critical ? 'Critical dependency' : 'Non-critical (degrades gracefully)'}{c.latencyMs !== undefined && ` · ${c.latencyMs} ms`}</p>
          </Card>
        ))}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Transactional outbox" description={`Transport: ${s.eventBus.transport}`} />
          <dl className="grid grid-cols-2 gap-4 p-5 text-sm">
            {Object.entries(s.outbox.counts).map(([k, v]) => (<div key={k}><dt className="text-slate-500">{humanize(k)}</dt><dd className="tabular text-lg font-semibold">{v}</dd></div>))}
            <div><dt className="text-slate-500">Oldest unpublished</dt><dd className="tabular text-lg font-semibold">{s.outbox.oldestPendingSeconds}s</dd></div>
          </dl>
          {outbox.data?.items.length ? (
            <ul className="divide-y divide-slate-100 border-t border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
              {outbox.data.items.map((e) => (<li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3"><span className="min-w-0"><span className="font-medium">{e.eventType}</span><span className="block truncate text-xs text-rose-600">{e.lastError}</span></span><Button size="sm" variant="secondary" loading={requeue.isPending} onClick={() => requeue.mutate(e.eventId)}>Requeue</Button></li>))}
            </ul>
          ) : null}
        </Card>
        <Card>
          <CardHeader title="Kafka consumer lag" />
          <div className="p-5 text-sm">
            {Object.keys(s.eventBus.consumerLag).length === 0 ? <p className="text-slate-500">No lag data (in-memory transport or Kafka not connected).</p> : (
              <ul className="space-y-2">{Object.entries(s.eventBus.consumerLag).map(([group, topics]) => (<li key={group}><p className="font-medium">{group}</p><p className="text-xs text-slate-500">total lag {Object.values(topics).reduce((a, b) => a + b, 0)} across {Object.keys(topics).length} topics</p></li>))}</ul>
            )}
          </div>
        </Card>
      </div>
      <Card className="mt-6">
        <CardHeader title="Background jobs" description="Lease-locked: each runs on exactly one instance per interval." />
        <DataTable
          rows={s.jobs.map((j) => ({ ...j, id: j.name }))}
          columns={[
            { header: 'Job', cell: (j) => <span className="font-medium">{j.name}</span> },
            { header: 'Last run', cell: (j) => (j.lastFinishedAt ? timeAgo(j.lastFinishedAt) : '—') },
            { header: 'Status', cell: (j) => (j.running ? <Badge tone="info">Running</Badge> : <Badge tone={j.lastStatus === 'SUCCESS' ? 'success' : j.lastStatus ? 'danger' : 'neutral'}>{j.lastStatus ?? 'never'}</Badge>) },
            { header: 'Duration', cell: (j) => (j.lastDurationMs !== null ? `${j.lastDurationMs} ms` : '—') },
            { header: 'Next run', cell: (j) => formatDateTime(j.nextRunAt) },
            { header: 'Runs', cell: (j) => j.runs },
          ]}
          emptyTitle="Jobs have not run yet"
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ settings
const LIMIT_FIELDS: [keyof TransferLimits, string, 'money' | 'int'][] = [
  ['minAmount', 'Minimum per transfer', 'money'],
  ['maxAmount', 'Maximum per transfer', 'money'],
  ['dailyAmountLimit', 'Daily amount limit', 'money'],
  ['dailyCountLimit', 'Daily transfer count', 'int'],
  ['newAccountAgeDays', 'New-account period (days)', 'int'],
  ['newAccountMaxAmount', 'New-account max per transfer', 'money'],
  ['newAccountDailyAmountLimit', 'New-account daily limit', 'money'],
  ['largeTransferThreshold', 'Large-transfer risk threshold', 'money'],
];

export function AdminSettingsPage() {
  const limits = useQuery({ queryKey: qk.admin('limits'), queryFn: adminApi.limits });
  if (limits.isLoading) return <LoadingRows />;
  if (limits.isError) return <ErrorState error={limits.error} onRetry={() => limits.refetch()} />;
  return <LimitsForm key={limits.data!.version} limits={limits.data!} />;
}

function LimitsForm({ limits }: { limits: TransferLimits }) {
  const canEdit = isSuperAdmin(useAuth().user?.role);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(LIMIT_FIELDS.map(([k, , kind]) => [k, kind === 'money' ? formatMinor(limits[k], 'INR', { symbol: false }).replace(/,/g, '') : String(limits[k])])),
  );
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (next: Omit<TransferLimits, 'version'>) => adminApi.updateLimits(next, limits.version),
    onSuccess: () => { toast.success('Transfer limits updated'); void queryClient.invalidateQueries({ queryKey: qk.admin('limits') }); },
    onError: (e) => setError(e instanceof ApiError ? (e.code === 'CONCURRENT_MODIFICATION' ? 'Another administrator changed the limits. Reload to see the latest values.' : e.message) : 'Save failed'),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const next = Object.fromEntries(LIMIT_FIELDS.map(([k, label, kind]) => {
        const raw = values[k] ?? '';
        const v = kind === 'money' ? parseMajorToMinor(raw, 'INR') : Number.parseInt(raw, 10);
        if (!Number.isSafeInteger(v) || (k !== 'newAccountAgeDays' && v <= 0)) throw new Error(`${label}: enter a valid value`);
        return [k, v];
      })) as Omit<TransferLimits, 'version'>;
      save.mutate(next);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <>
      <PageHeader title="Settings" description="Global transfer limits (INR). Per-user overrides are set on each user’s page." />
      <Card className="max-w-3xl">
        <CardHeader title="Transfer limits" description={`Version ${limits.version} — saved with optimistic concurrency`} />
        <form onSubmit={submit} className="grid gap-4 p-5 sm:grid-cols-2" noValidate>
          {!canEdit && <div className="sm:col-span-2"><Alert tone="info">Read-only: only a Super Admin can change global limits.</Alert></div>}
          {error && <div className="sm:col-span-2"><Alert tone="danger">{error}</Alert></div>}
          {LIMIT_FIELDS.map(([k, label, kind]) => (
            <Field key={k} label={kind === 'money' ? `${label} (₹)` : label} htmlFor={`lim-${k}`}>
              <Input id={`lim-${k}`} disabled={!canEdit} inputMode={kind === 'money' ? 'decimal' : 'numeric'} value={values[k]} onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))} />
            </Field>
          ))}
          {canEdit && <div className="sm:col-span-2"><Button type="submit" loading={save.isPending}>Save limits</Button></div>}
        </form>
      </Card>
    </>
  );
}
