import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BadgeCheck, RotateCcw, Search, ShieldAlert } from 'lucide-react';
import { ApiError } from '../../api/client';
import { adminApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import type { Transaction, Wallet } from '../../api/types';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select } from '../../components/ui/primitives';
import { DataTable } from '../../components/ui/data-table';
import { ErrorState, LoadingRows, Modal } from '../../components/ui/feedback';
import { useToast } from '../../components/ui/toast';
import { MoneyText, SimulatedBadge, StatusBadge, TYPE_LABEL } from '../../components/domain/money';
import { formatMinor, parseMajorToMinor } from '../../lib/money';
import { formatDateTime, humanize, newIdempotencyKey } from '../../lib/utils';
import { useListParams } from '../../lib/use-list-params';
import { statusTone } from './users';

type AdminWallet = Wallet & { owner: { id: string; fullName: string; email: string; status: string } | null };

function WalletActionDialog({ wallet, action, onClose }: { wallet: AdminWallet; action: 'freeze' | 'unfreeze' | 'deposit'; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [key] = useState(newIdempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();
  const m = useMutation({
    mutationFn: async () => {
      if (action === 'deposit') return adminApi.deposit(wallet.id, { amount: parseMajorToMinor(amount, wallet.currency), currency: wallet.currency, description: reason || 'Administrative credit (simulated)' }, key);
      // expectedVersion → optimistic concurrency: fails if the wallet changed since this page loaded.
      return action === 'freeze' ? adminApi.freeze(wallet.id, reason, wallet.version) : adminApi.unfreeze(wallet.id, reason, wallet.version);
    },
    onSuccess: () => {
      toast.success(action === 'deposit' ? 'Simulated deposit completed' : `Wallet ${action === 'freeze' ? 'frozen' : 'unfrozen'}`);
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError ? (e.code === 'CONCURRENT_MODIFICATION' ? 'The wallet changed since you opened it (e.g. a transfer happened). Reload and try again.' : e.message) : (e as Error).message),
  });
  const title = action === 'deposit' ? 'Simulated deposit' : action === 'freeze' ? 'Freeze wallet' : 'Unfreeze wallet';
  return (
    <Modal open onClose={onClose} title={`${title} — ${wallet.owner?.fullName ?? wallet.id}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={action === 'freeze' ? 'danger' : 'primary'} loading={m.isPending} disabled={action !== 'deposit' && reason.trim().length < 3} onClick={() => m.mutate()}>{title}</Button></>}>
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {action === 'deposit' && (
          <>
            <Alert tone="warning">Simulated funds — an authorised administrative workflow. Posted against the settlement wallet and fully audited.</Alert>
            <Field label={`Amount (${wallet.currency})`} htmlFor="adm-amount"><Input id="adm-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          </>
        )}
        <Field label={action === 'deposit' ? 'Description' : 'Reason (audited)'} htmlFor="adm-reason"><Input id="adm-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={140} /></Field>
        {action === 'freeze' && <p className="text-sm text-slate-500">A frozen wallet can neither send nor receive. The owner is notified.</p>}
      </div>
    </Modal>
  );
}

export function AdminWalletsPage() {
  const lp = useListParams();
  const [search, setSearch] = useState(lp.get('search'));
  const [dialog, setDialog] = useState<{ wallet: AdminWallet; action: 'freeze' | 'unfreeze' | 'deposit' } | null>(null);
  const params = lp.query(['search', 'status', 'currency']);
  const wallets = useQuery({ queryKey: qk.admin('wallets', params), queryFn: () => adminApi.wallets(params), placeholderData: keepPreviousData });

  return (
    <>
      <PageHeader title="Wallets" description="Freeze, unfreeze and fund user wallets." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-4 dark:border-slate-800">
          <form className="flex gap-2 sm:col-span-2" onSubmit={(e) => { e.preventDefault(); lp.set('search', search.trim()); }}>
            <Input aria-label="Search by owner" placeholder="Owner name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
            <Button type="submit" variant="secondary" aria-label="Search" icon={<Search className="size-4" />} />
          </form>
          <Select aria-label="Status" value={lp.get('status')} onChange={(e) => lp.set('status', e.target.value)}><option value="">All statuses</option><option>ACTIVE</option><option>FROZEN</option><option>CLOSED</option></Select>
          <Select aria-label="Currency" value={lp.get('currency')} onChange={(e) => lp.set('currency', e.target.value)}><option value="">All currencies</option><option>INR</option><option>USD</option></Select>
        </div>
        <DataTable<AdminWallet>
          loading={wallets.isLoading}
          error={wallets.error}
          onRetry={() => wallets.refetch()}
          rows={wallets.data?.items}
          pagination={wallets.data?.pagination}
          onPage={(p) => lp.set('page', String(p))}
          columns={[
            { header: 'Owner', cell: (w) => (w.owner ? <Link to={`/admin/users/${w.owner.id}`} className="font-medium hover:text-brand-600">{w.owner.fullName}<span className="block text-xs font-normal text-slate-500">{w.owner.email}</span></Link> : '—') },
            { header: 'Balance', className: 'text-right', cell: (w) => <span className="tabular font-medium">{formatMinor(w.balance, w.currency)}</span> },
            { header: 'Status', cell: (w) => (<><Badge tone={statusTone(w.status)}>{w.status}</Badge>{w.frozenReason && <span className="block text-xs text-slate-500">{w.frozenReason}</span>}</>) },
            { header: 'Version', cell: (w) => <span className="tabular text-slate-500">v{w.version}</span> },
            {
              header: 'Actions',
              cell: (w) => (
                <div className="flex gap-2">
                  {w.status === 'ACTIVE' && <Button size="sm" variant="secondary" onClick={() => setDialog({ wallet: w, action: 'freeze' })}>Freeze</Button>}
                  {w.status === 'FROZEN' && <Button size="sm" variant="secondary" onClick={() => setDialog({ wallet: w, action: 'unfreeze' })}>Unfreeze</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ wallet: w, action: 'deposit' })} disabled={w.status !== 'ACTIVE'}>Deposit</Button>
                  <Link className="inline-flex h-8 items-center rounded-lg px-3 text-sm text-brand-600 hover:bg-brand-50 dark:hover:bg-slate-800" to={`/admin/reconciliation?wallet=${w.id}`}>Reconcile</Link>
                </div>
              ),
            },
          ]}
        />
      </Card>
      {dialog && <WalletActionDialog {...dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

export function AdminTransactionsPage() {
  const lp = useListParams();
  const navigate = useNavigate();
  const [search, setSearch] = useState(lp.get('search'));
  const params = lp.query(['search', 'type', 'status', 'userId', 'walletId', 'sortBy', 'sortOrder']);
  const txs = useQuery({ queryKey: qk.admin('transactions', params), queryFn: () => adminApi.transactions(params), placeholderData: keepPreviousData });
  return (
    <>
      <PageHeader title="Transactions" description="System-wide money movements." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-5 dark:border-slate-800">
          <form className="flex gap-2 sm:col-span-2" onSubmit={(e) => { e.preventDefault(); lp.set('search', search.trim()); }}>
            <Input aria-label="Search transactions" placeholder="Reference, name or description" value={search} onChange={(e) => setSearch(e.target.value)} />
            <Button type="submit" variant="secondary" aria-label="Search" icon={<Search className="size-4" />} />
          </form>
          <Select aria-label="Type" value={lp.get('type')} onChange={(e) => lp.set('type', e.target.value)}><option value="">All types</option>{Object.entries(TYPE_LABEL).map(([v, l]) => (<option key={v} value={v}>{l}</option>))}</Select>
          <Select aria-label="Status" value={lp.get('status')} onChange={(e) => lp.set('status', e.target.value)}><option value="">All statuses</option>{['COMPLETED', 'FAILED', 'PROCESSING', 'CANCELLED', 'PENDING'].map((s) => (<option key={s}>{s}</option>))}</Select>
          <Select aria-label="Sort" value={`${lp.get('sortBy') || 'createdAt'}:${lp.get('sortOrder') || 'desc'}`} onChange={(e) => { const [b, o] = e.target.value.split(':'); lp.set('sortBy', b!); lp.set('sortOrder', o!); }}>
            <option value="createdAt:desc">Newest</option><option value="createdAt:asc">Oldest</option><option value="amount:desc">Largest</option><option value="amount:asc">Smallest</option>
          </Select>
        </div>
        <DataTable<Transaction>
          loading={txs.isLoading}
          error={txs.error}
          onRetry={() => txs.refetch()}
          rows={txs.data?.items}
          pagination={txs.data?.pagination}
          onPage={(p) => lp.set('page', String(p))}
          onRowClick={(t) => navigate(`/admin/transactions/${t.id}`)}
          columns={[
            { header: 'Reference', cell: (t) => <span className="font-mono text-xs">{t.reference}</span> },
            { header: 'Type', cell: (t) => (<span className="flex items-center gap-1.5">{TYPE_LABEL[t.type]} {t.simulated && <SimulatedBadge />}</span>) },
            { header: 'From → To', cell: (t) => <span className="text-sm">{t.from.name} → {t.to.name}</span> },
            { header: 'Amount', className: 'text-right', cell: (t) => <span className="tabular font-medium">{t.amountFormatted}</span> },
            { header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
            { header: 'Created', cell: (t) => <span className="whitespace-nowrap">{formatDateTime(t.createdAt)}</span> },
          ]}
        />
      </Card>
    </>
  );
}

export function AdminTransactionDetailPage() {
  const { id = '' } = useParams();
  const detail = useQuery({ queryKey: qk.admin('transaction', id), queryFn: () => adminApi.transaction(id) });
  const [refundOpen, setRefundOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  const toast = useToast();
  const queryClient = useQueryClient();
  const refund = useMutation({
    mutationFn: () => adminApi.refund(id, reason || 'Administrative refund', key),
    onSuccess: ({ data }) => {
      toast.success('Simulated refund completed', data.reference);
      setRefundOpen(false);
      setKey(newIdempotencyKey());
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });
  if (detail.isLoading) return <LoadingRows rows={6} />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} />;
  const d = detail.data!;
  const t = d.transaction;
  const canRefund = t.type === 'TRANSFER' && t.status === 'COMPLETED' && !t.refundTransactionId;

  return (
    <>
      <Link to="/admin/transactions" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900 dark:hover:text-white"><ArrowLeft className="size-4" aria-hidden /> Transactions</Link>
      <PageHeader title={t.reference} description={`${TYPE_LABEL[t.type]} · ${formatDateTime(t.createdAt)}`} actions={canRefund && <Button variant="secondary" icon={<RotateCcw className="size-4" />} onClick={() => setRefundOpen(true)}>Refund (simulated)</Button>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-6 lg:col-span-2">
          <div className="flex flex-wrap items-center gap-3"><MoneyText amount={t.amount} currency={t.currency} className="text-3xl" /><StatusBadge status={t.status} />{t.simulated && <SimulatedBadge />}</div>
          {t.failureReason && <div className="mt-4"><Alert tone="danger" title={t.failureCode ?? 'Failed'}>{t.failureReason}</Alert></div>}
          <dl className="mt-6 grid gap-4 text-sm sm:grid-cols-2">
            {[
              ['From', `${t.from.name} (wallet ${t.from.walletId})`],
              ['To', `${t.to.name} (wallet ${t.to.walletId})`],
              ['Initiated by', `${d.initiatedBy.role} ${d.initiatedBy.userId}`],
              ['Idempotency-Key', d.idempotencyKey ?? '—'],
              ['Description', t.description || '—'],
              ['Completed', formatDateTime(t.completedAt)],
            ].map(([k, v]) => (<div key={k}><dt className="text-slate-500">{k}</dt><dd className="mt-0.5 font-medium break-all">{v}</dd></div>))}
          </dl>
          {(d.relatedTransaction || d.refundTransaction) && (
            <div className="mt-6 space-y-1 text-sm">
              {d.relatedTransaction && <Link className="block text-brand-600" to={`/admin/transactions/${d.relatedTransaction.id}`}>Original: {d.relatedTransaction.reference} →</Link>}
              {d.refundTransaction && <Link className="block text-brand-600" to={`/admin/transactions/${d.refundTransaction.id}`}>Refund: {d.refundTransaction.reference} →</Link>}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Ledger verification" />
          <div className="space-y-3 p-5 text-sm">
            {d.ledgerEntries.map((e) => (
              <div key={e.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                <p className="flex justify-between font-medium"><span>{e.direction}</span><span className="tabular">{e.amountFormatted}</span></p>
                <p className="mt-1 font-mono text-xs text-slate-500">wallet {e.walletId} · #{e.sequence}</p>
                <p className="tabular text-xs text-slate-500">balance after {e.balanceAfterFormatted}</p>
              </div>
            ))}
            {d.ledgerVerification.balanced ? (
              <p className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400"><BadgeCheck className="size-4" aria-hidden /> Balanced ({d.ledgerVerification.entries} postings)</p>
            ) : (
              <p className="flex items-center gap-1.5 text-slate-500"><ShieldAlert className="size-4" aria-hidden /> {d.ledgerVerification.entries === 0 ? 'No postings (no money moved)' : 'NOT balanced — investigate'}</p>
            )}
          </div>
        </Card>
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Audit trail" />
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {d.auditTrail.length ? d.auditTrail.map((a) => (<li key={a.id} className="px-5 py-3"><p className="font-medium">{humanize(a.action)} <Badge tone={a.outcome === 'SUCCESS' ? 'success' : 'danger'}>{a.outcome}</Badge></p><p className="text-xs text-slate-500">{a.actorRole} {a.actorId ?? ''} · {formatDateTime(a.createdAt)}</p></li>)) : <li className="px-5 py-3 text-slate-500">No audit entries</li>}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Risk flags" />
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {d.riskFlags.length ? d.riskFlags.map((f) => (<li key={f.id} className="flex justify-between px-5 py-3"><span>{humanize(f.rule)}<span className="block text-xs text-slate-500">{f.description}</span></span><Badge tone={f.severity === 'HIGH' ? 'danger' : 'warning'}>{f.severity} · {f.status}</Badge></li>)) : <li className="px-5 py-3 text-slate-500">None</li>}
          </ul>
        </Card>
      </div>
      <Modal open={refundOpen} onClose={() => setRefundOpen(false)} title="Administrative refund (simulated)" footer={<><Button variant="secondary" onClick={() => setRefundOpen(false)}>Cancel</Button><Button variant="danger" loading={refund.isPending} onClick={() => refund.mutate()}>Refund {t.amountFormatted}</Button></>}>
        <div className="space-y-4">
          {refund.isError && <Alert tone="danger">{refund.error instanceof ApiError ? refund.error.message : 'Refund failed'}</Alert>}
          <p className="text-sm text-slate-500">Moves {formatMinor(t.amount, t.currency)} from {t.to.name} back to {t.from.name} as a new compensating transaction.</p>
          <Field label="Reason (audited)" htmlFor="adm-refund-reason"><Input id="adm-refund-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={100} /></Field>
        </div>
      </Modal>
    </>
  );
}
