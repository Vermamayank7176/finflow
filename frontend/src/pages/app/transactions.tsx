import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BadgeCheck, RotateCcw, Search } from 'lucide-react';
import { ApiError } from '../../api/client';
import { transferApi, walletApi, type TxQuery } from '../../api/endpoints';
import { moneyKeys, qk } from '../../api/query-keys';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Button, Card, CardHeader, Field, Input, Select } from '../../components/ui/primitives';
import { EmptyState, ErrorState, LoadingRows, Modal, Pagination } from '../../components/ui/feedback';
import { MoneyText, SimulatedBadge, StatusBadge, TransactionRow, TYPE_LABEL } from '../../components/domain/money';
import { useToast } from '../../components/ui/toast';
import { formatMinor } from '../../lib/money';
import { formatDateTime, newIdempotencyKey } from '../../lib/utils';

/** Filter state lives in the URL: shareable, back-button friendly. */
export function TransactionsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [search, setSearch] = useState(params.get('search') ?? '');
  const query: TxQuery = {
    page: Number(params.get('page') ?? 1),
    limit: 20,
    type: params.get('type') || undefined,
    status: params.get('status') || undefined,
    direction: (params.get('direction') as TxQuery['direction']) || undefined,
    search: params.get('search') || undefined,
    from: params.get('from') || undefined,
    to: params.get('to') ? `${params.get('to')}T23:59:59.999Z` : undefined,
    sortBy: (params.get('sortBy') as TxQuery['sortBy']) || 'createdAt',
    sortOrder: (params.get('sortOrder') as TxQuery['sortOrder']) || 'desc',
  };
  const list = useQuery({ queryKey: qk.transactions(query), queryFn: () => walletApi.transactions(query), placeholderData: keepPreviousData });

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  return (
    <>
      <PageHeader title="Transactions" description="Every transfer, deposit, withdrawal and refund on your wallet." />
      <Card>
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-2 lg:grid-cols-6 dark:border-slate-800">
          <form
            className="flex gap-2 lg:col-span-2"
            onSubmit={(e) => {
              e.preventDefault();
              set('search', search.trim());
            }}
          >
            <label htmlFor="tx-search" className="sr-only">
              Search
            </label>
            <Input id="tx-search" placeholder="Reference, name or description" value={search} onChange={(e) => setSearch(e.target.value)} />
            <Button type="submit" variant="secondary" aria-label="Search" icon={<Search className="size-4" />} />
          </form>
          <Select aria-label="Type" value={params.get('type') ?? ''} onChange={(e) => set('type', e.target.value)}>
            <option value="">All types</option>
            {Object.entries(TYPE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
          <Select aria-label="Status" value={params.get('status') ?? ''} onChange={(e) => set('status', e.target.value)}>
            <option value="">All statuses</option>
            {['COMPLETED', 'FAILED', 'PROCESSING', 'CANCELLED'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <Select aria-label="Direction" value={params.get('direction') ?? ''} onChange={(e) => set('direction', e.target.value)}>
            <option value="">In & out</option>
            <option value="RECEIVED">Received</option>
            <option value="SENT">Sent</option>
          </Select>
          <Select aria-label="Sort" value={`${query.sortBy}:${query.sortOrder}`} onChange={(e) => { const [b, o] = e.target.value.split(':'); const next = new URLSearchParams(params); next.set('sortBy', b!); next.set('sortOrder', o!); setParams(next); }}>
            <option value="createdAt:desc">Newest first</option>
            <option value="createdAt:asc">Oldest first</option>
            <option value="amount:desc">Largest amount</option>
            <option value="amount:asc">Smallest amount</option>
          </Select>
          <div className="flex gap-2 lg:col-span-2">
            <Input type="date" aria-label="From date" value={params.get('from') ?? ''} onChange={(e) => set('from', e.target.value)} />
            <Input type="date" aria-label="To date" value={params.get('to') ?? ''} onChange={(e) => set('to', e.target.value)} />
          </div>
        </div>
        {list.isLoading ? (
          <LoadingRows />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : list.data!.items.length === 0 ? (
          <EmptyState title="No transactions match" description="Try clearing the filters." />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {list.data!.items.map((tx) => (
              <TransactionRow key={tx.id} tx={tx} onClick={() => navigate(`/app/transactions/${tx.id}`)} />
            ))}
          </ul>
        )}
        <Pagination meta={list.data?.pagination} onPage={(p) => set('page', String(p))} />
      </Card>
    </>
  );
}

export function TransactionDetailPage() {
  const { id = '' } = useParams();
  const detail = useQuery({ queryKey: qk.transaction(id), queryFn: () => transferApi.detail(id) });
  const [refundOpen, setRefundOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [refundKey, setRefundKey] = useState(newIdempotencyKey);
  const queryClient = useQueryClient();
  const toast = useToast();
  const refund = useMutation({
    mutationFn: () => transferApi.refund(id, reason || undefined, refundKey),
    onSuccess: ({ data }) => {
      toast.success('Simulated refund completed', `${data.amountFormatted} returned · ${data.reference}`);
      setRefundOpen(false);
      setRefundKey(newIdempotencyKey());
      for (const k of moneyKeys) void queryClient.invalidateQueries({ queryKey: k });
      void queryClient.invalidateQueries({ queryKey: qk.transaction(id) });
    },
  });

  if (detail.isLoading) return <LoadingRows rows={6} />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} />;
  const tx = detail.data!;

  return (
    <>
      <Link to="/app/transactions" className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900 dark:hover:text-white">
        <ArrowLeft className="size-4" aria-hidden /> All transactions
      </Link>
      <PageHeader
        title={`${TYPE_LABEL[tx.type]} ${tx.reference}`}
        description={formatDateTime(tx.createdAt)}
        actions={
          tx.refundable && (
            <Button variant="secondary" icon={<RotateCcw className="size-4" />} onClick={() => setRefundOpen(true)}>
              Refund (simulated)
            </Button>
          )
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-6 lg:col-span-2">
          <div className="flex flex-wrap items-center gap-3">
            <MoneyText amount={tx.amount} currency={tx.currency} direction={tx.status === 'COMPLETED' ? tx.direction : null} className="text-3xl" />
            <StatusBadge status={tx.status} />
            {tx.simulated && <SimulatedBadge />}
          </div>
          {tx.failureReason && (
            <div className="mt-4">
              <Alert tone="danger" title={tx.failureCode ?? 'Failed'}>
                {tx.failureReason}
              </Alert>
            </div>
          )}
          <dl className="mt-6 grid gap-4 text-sm sm:grid-cols-2">
            {[
              ['From', tx.from.name],
              ['To', tx.to.name],
              ['Description', tx.description || '—'],
              ['Reference', tx.reference],
              ['Created', formatDateTime(tx.createdAt)],
              ['Completed', formatDateTime(tx.completedAt)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-slate-500">{k}</dt>
                <dd className="mt-0.5 font-medium break-words">{v}</dd>
              </div>
            ))}
          </dl>
          {(tx.relatedTransactionId || tx.refundTransactionId) && (
            <p className="mt-6 text-sm">
              {tx.relatedTransactionId && (
                <Link className="font-medium text-brand-600" to={`/app/transactions/${tx.relatedTransactionId}`}>
                  View original transfer →
                </Link>
              )}
              {tx.refundTransactionId && (
                <Link className="font-medium text-brand-600" to={`/app/transactions/${tx.refundTransactionId}`}>
                  Refunded on {formatDateTime(tx.refundedAt)} — view refund →
                </Link>
              )}
            </p>
          )}
        </Card>
        <Card>
          <CardHeader title="Ledger proof" description="Immutable double-entry postings" />
          <div className="space-y-3 p-5 text-sm">
            {tx.ledgerEntries.length === 0 ? (
              <p className="text-slate-500">No postings — this transaction did not move money.</p>
            ) : (
              tx.ledgerEntries.map((e) => (
                <div key={e.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <p className="flex justify-between font-medium">
                    <span>
                      {e.direction} #{e.sequence}
                    </span>
                    <span className="tabular">{e.amountFormatted}</span>
                  </p>
                  <p className="tabular mt-1 text-xs text-slate-500">Balance after: {e.balanceAfterFormatted}</p>
                </div>
              ))
            )}
            {tx.ledger.balanced && (
              <p className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <BadgeCheck className="size-4" aria-hidden /> Balanced: debits {formatMinor(tx.ledger.totalDebit, tx.currency)} = credits {formatMinor(tx.ledger.totalCredit, tx.currency)}
              </p>
            )}
          </div>
        </Card>
      </div>
      <Modal
        open={refundOpen}
        onClose={() => setRefundOpen(false)}
        title="Refund this transfer (simulated)"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRefundOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={refund.isPending} onClick={() => refund.mutate()}>
              Refund {tx.amountFormatted}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            A new compensating transaction will return {tx.amountFormatted} to {tx.from.name}. The original transfer and its ledger entries are preserved.
          </p>
          {refund.isError && <Alert tone="danger">{refund.error instanceof ApiError ? refund.error.message : 'Refund failed'}</Alert>}
          <Field label="Reason (optional)" htmlFor="refund-reason">
            <Input id="refund-reason" maxLength={100} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </>
  );
}
