import { Link, useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { walletApi } from '../../api/endpoints';
import { qk } from '../../api/query-keys';
import { PageHeader } from '../../components/layout/shell';
import { Badge, Card, Select } from '../../components/ui/primitives';
import { EmptyState, ErrorState, LoadingRows, Pagination } from '../../components/ui/feedback';
import { TYPE_LABEL } from '../../components/domain/money';
import { formatDateTime } from '../../lib/utils';

export default function LedgerPage() {
  const [params, setParams] = useSearchParams();
  const query = { page: Number(params.get('page') ?? 1), limit: 25, direction: params.get('direction') || undefined, type: params.get('type') || undefined };
  const ledger = useQuery({ queryKey: qk.ledger(query), queryFn: () => walletApi.ledger(query), placeholderData: keepPreviousData });
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next);
  };

  return (
    <>
      <PageHeader title="Ledger" description="Your append-only double-entry postings. Credits increase and debits decrease your balance; entries are never edited or deleted." />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-slate-200 p-4 dark:border-slate-800">
          <Select aria-label="Direction" className="w-40" value={params.get('direction') ?? ''} onChange={(e) => set('direction', e.target.value)}>
            <option value="">Debits & credits</option>
            <option value="CREDIT">Credits</option>
            <option value="DEBIT">Debits</option>
          </Select>
          <Select aria-label="Type" className="w-44" value={params.get('type') ?? ''} onChange={(e) => set('type', e.target.value)}>
            <option value="">All types</option>
            {Object.entries(TYPE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </div>
        {ledger.isLoading ? (
          <LoadingRows />
        ) : ledger.isError ? (
          <ErrorState error={ledger.error} onRetry={() => ledger.refetch()} />
        ) : ledger.data!.items.length === 0 ? (
          <EmptyState title="No ledger entries yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs tracking-wide text-slate-500 uppercase dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-3 font-medium">Seq</th>
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium">Transaction</th>
                  <th className="px-4 py-3 font-medium">Direction</th>
                  <th className="px-4 py-3 text-right font-medium">Amount</th>
                  <th className="px-4 py-3 text-right font-medium">Balance after</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {ledger.data!.items.map((e) => (
                  <tr key={e.id}>
                    <td className="tabular px-4 py-3 text-slate-500">#{e.sequence}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{formatDateTime(e.createdAt)}</td>
                    <td className="px-4 py-3">
                      <Link className="font-mono text-xs text-brand-600" to={`/app/transactions/${e.transactionId}`}>
                        {e.transactionReference}
                      </Link>
                      <span className="block text-xs text-slate-500">{TYPE_LABEL[e.transactionType]}</span>
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={e.direction === 'CREDIT' ? 'success' : 'neutral'}>{e.direction}</Badge>
                    </td>
                    <td className="tabular px-4 py-3 text-right font-medium">{e.amountFormatted}</td>
                    <td className="tabular px-4 py-3 text-right">{e.balanceAfterFormatted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination meta={ledger.data?.pagination} onPage={(p) => set('page', String(p))} />
      </Card>
    </>
  );
}
