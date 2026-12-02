import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, BadgeCheck, FlaskConical, ShieldAlert } from 'lucide-react';
import { ApiError } from '../../api/client';
import { walletApi } from '../../api/endpoints';
import { moneyKeys, qk } from '../../api/query-keys';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Skeleton } from '../../components/ui/primitives';
import { ErrorState, Modal } from '../../components/ui/feedback';
import { useToast } from '../../components/ui/toast';
import { formatMinor, MoneyParseError, parseMajorToMinor } from '../../lib/money';
import { formatDateTime, newIdempotencyKey } from '../../lib/utils';

function SimulationDialog({ kind, currency, open, onClose }: { kind: 'deposit' | 'withdraw'; currency: string; open: boolean; onClose: () => void }) {
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  // One key per dialog session: a retry after a timeout cannot double-apply.
  const [key, setKey] = useState(newIdempotencyKey);
  const queryClient = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: (minor: number) =>
      (kind === 'deposit' ? walletApi.deposit : walletApi.withdraw)({ amount: minor, currency, description: description || undefined }, key),
    onSuccess: ({ data, replayed }) => {
      for (const k of moneyKeys) void queryClient.invalidateQueries({ queryKey: k });
      toast.success(kind === 'deposit' ? 'Simulated deposit completed' : 'Simulated withdrawal completed', `${data.amountFormatted} · ${data.reference}${replayed ? ' (replayed)' : ''}`);
      setAmount('');
      setDescription('');
      setKey(newIdempotencyKey());
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Request failed — retry safely with the same request.'),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const minor = parseMajorToMinor(amount, currency);
      if (minor <= 0) throw new MoneyParseError('Amount must be greater than zero');
      mutation.mutate(minor);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid amount');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={kind === 'deposit' ? 'Add simulated funds' : 'Simulated withdrawal'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button form="sim-form" type="submit" loading={mutation.isPending}>
            {kind === 'deposit' ? 'Deposit' : 'Withdraw'}
          </Button>
        </>
      }
    >
      <form id="sim-form" onSubmit={submit} className="space-y-4">
        <Alert tone="warning">
          <span className="flex items-center gap-2">
            <FlaskConical className="size-4" aria-hidden /> This is a simulation. No bank account is {kind === 'deposit' ? 'charged' : 'credited'}.
          </span>
        </Alert>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={`Amount (${currency})`} htmlFor="sim-amount">
          <Input id="sim-amount" inputMode="decimal" placeholder="1000.00" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
        </Field>
        <Field label="Description (optional)" htmlFor="sim-desc">
          <Input id="sim-desc" maxLength={140} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <p className="font-mono text-xs text-slate-500">Idempotency-Key: {key}</p>
      </form>
    </Modal>
  );
}

export default function WalletPage() {
  const summary = useQuery({ queryKey: qk.summary, queryFn: walletApi.summary });
  const [dialog, setDialog] = useState<'deposit' | 'withdraw' | null>(null);
  if (summary.isError) return <ErrorState error={summary.error} onRetry={() => summary.refetch()} />;
  const s = summary.data;
  const c = s?.wallet.currency ?? 'INR';

  return (
    <>
      <PageHeader
        title="Wallet"
        description="Balance, ledger proof, limits and simulated funding."
        actions={
          <>
            <Button variant="secondary" icon={<ArrowUpFromLine className="size-4" />} onClick={() => setDialog('withdraw')} disabled={!s || s.wallet.status !== 'ACTIVE'}>
              Withdraw
            </Button>
            <Button icon={<ArrowDownToLine className="size-4" />} onClick={() => setDialog('deposit')} disabled={!s || s.wallet.status !== 'ACTIVE'}>
              Add funds
            </Button>
          </>
        }
      />
      {!s ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-48" />
          <Skeleton className="h-48" />
        </div>
      ) : (
        <>
          {s.wallet.status !== 'ACTIVE' && (
            <div className="mb-6">
              <Alert tone="danger" title={`Wallet ${s.wallet.status.toLowerCase()}`}>
                {s.wallet.frozenReason ?? 'Contact support.'} {s.wallet.frozenAt && `(since ${formatDateTime(s.wallet.frozenAt)})`}
              </Alert>
            </div>
          )}
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader title="Balance" description={`Wallet ${s.wallet.id}`} action={<Badge tone={s.wallet.status === 'ACTIVE' ? 'success' : 'danger'}>{s.wallet.status}</Badge>} />
              <div className="p-5">
                <p className="tabular text-4xl font-semibold tracking-tight">{formatMinor(s.wallet.balance, c)}</p>
                <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <dt className="text-slate-500">Total credits</dt>
                    <dd className="tabular font-medium text-emerald-600">{formatMinor(s.ledger.totalCredits, c)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Total debits</dt>
                    <dd className="tabular font-medium">{formatMinor(s.ledger.totalDebits, c)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Ledger entries</dt>
                    <dd className="tabular font-medium">{s.ledger.entries}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Ledger-derived balance</dt>
                    <dd className="tabular font-medium">{formatMinor(s.ledger.ledgerBalance, c)}</dd>
                  </div>
                </dl>
                <div className="mt-5">
                  {s.ledger.snapshotMatchesLedger ? (
                    <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
                      <BadgeCheck className="size-4" aria-hidden /> Balance verified: snapshot equals Σ credits − Σ debits of your immutable ledger.
                    </p>
                  ) : (
                    <p className="flex items-center gap-2 text-sm text-rose-600">
                      <ShieldAlert className="size-4" aria-hidden /> Balance under reconciliation review.
                    </p>
                  )}
                </div>
              </div>
            </Card>
            <Card>
              <CardHeader title="Limits & today’s usage" description={s.limits.newAccount ? 'New-account limits apply for your first days.' : 'Standard limits'} />
              <dl className="grid grid-cols-2 gap-4 p-5 text-sm">
                <div>
                  <dt className="text-slate-500">Per transfer</dt>
                  <dd className="tabular font-medium">
                    {formatMinor(s.limits.minAmount, c)} – {formatMinor(s.limits.maxAmount, c)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Daily amount</dt>
                  <dd className="tabular font-medium">{formatMinor(s.limits.dailyAmountLimit, c)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Sent today</dt>
                  <dd className="tabular font-medium">
                    {formatMinor(s.usageToday.outgoingAmount, c)} ({s.usageToday.outgoingCount}/{s.limits.dailyCountLimit})
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Remaining today</dt>
                  <dd className="tabular font-medium">{formatMinor(s.usageToday.remainingAmount, c)}</dd>
                </div>
              </dl>
              <div className="px-5 pb-5">
                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-label="Daily limit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((s.usageToday.outgoingAmount * 100) / s.limits.dailyAmountLimit))}>
                  <div className="h-full rounded-full bg-brand-600" style={{ width: `${Math.min(100, (s.usageToday.outgoingAmount * 100) / s.limits.dailyAmountLimit)}%` }} />
                </div>
              </div>
            </Card>
          </div>
        </>
      )}
      {s && dialog && <SimulationDialog kind={dialog} currency={c} open onClose={() => setDialog(null)} />}
    </>
  );
}
