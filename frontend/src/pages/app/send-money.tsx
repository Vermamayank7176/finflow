import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, FlaskConical, KeyRound, Search, Send, UserRound } from 'lucide-react';
import { ApiError } from '../../api/client';
import { transferApi, userApi, walletApi } from '../../api/endpoints';
import { moneyKeys, qk } from '../../api/query-keys';
import type { Transaction } from '../../api/types';
import { PageHeader } from '../../components/layout/shell';
import { Alert, Button, Card, Field, Input } from '../../components/ui/primitives';
import { formatMinor, MoneyParseError, parseMajorToMinor } from '../../lib/money';
import { cn, newIdempotencyKey } from '../../lib/utils';

interface SelectedRecipient {
  walletId: string;
  name: string;
  emailMasked?: string;
  currency?: string;
}
type Step = 'recipient' | 'amount' | 'confirm' | 'result';

/** Outcomes where the request MAY have been applied: retry with the SAME key, never a new one. */
export const isUncertainOutcome = (err: unknown) =>
  err instanceof ApiError && (err.status === 0 || err.code === 'REQUEST_TIMEOUT' || err.code === 'TRANSACTION_FAILED' || err.code === 'DUPLICATE_REQUEST' || err.status >= 500);

const STEPS: { id: Step; label: string }[] = [
  { id: 'recipient', label: 'Recipient' },
  { id: 'amount', label: 'Amount' },
  { id: 'confirm', label: 'Confirm' },
  { id: 'result', label: 'Done' },
];

export default function SendMoneyPage() {
  const [params] = useSearchParams();
  const preset = params.get('walletId') && params.get('name') ? { walletId: params.get('walletId')!, name: params.get('name')! } : null;
  const [step, setStep] = useState<Step>(preset ? 'amount' : 'recipient');
  const [recipient, setRecipient] = useState<SelectedRecipient | null>(preset);
  const [email, setEmail] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [description, setDescription] = useState('');
  const [minor, setMinor] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [result, setResult] = useState<{ tx: Transaction; replayed: boolean } | null>(null);
  const queryClient = useQueryClient();

  const balance = useQuery({ queryKey: [...qk.wallet, 'balance'], queryFn: walletApi.balance });
  const currency = balance.data?.currency ?? 'INR';

  const lookup = useMutation({
    mutationFn: (value: string) => userApi.lookupRecipient(value),
    onSuccess: (r) => {
      setRecipient({ walletId: r.walletId, name: r.fullName, emailMasked: r.emailMasked, currency: r.currency });
      setFormError(null);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : 'Lookup failed'),
  });

  const transfer = useMutation({
    mutationFn: () => transferApi.create({ recipientWalletId: recipient!.walletId, amount: minor, currency, description: description || undefined }, idempotencyKey!),
    onSuccess: ({ data, replayed }) => {
      setResult({ tx: data, replayed });
      setStep('result');
      for (const k of moneyKeys) void queryClient.invalidateQueries({ queryKey: k });
    },
  });

  const goToConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      const value = parseMajorToMinor(amountInput, currency);
      if (value <= 0) throw new MoneyParseError('Amount must be greater than zero');
      if (description.length > 140) throw new MoneyParseError('Description must be at most 140 characters');
      setMinor(value);
      // New logical operation → new key. It is kept for every retry of THIS confirmation.
      setIdempotencyKey(newIdempotencyKey());
      transfer.reset();
      setStep('confirm');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Invalid amount');
    }
  };

  const restart = () => {
    setStep('recipient');
    setRecipient(null);
    setEmail('');
    setAmountInput('');
    setDescription('');
    setIdempotencyKey(null);
    setResult(null);
    transfer.reset();
  };

  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const currencyMismatch = recipient?.currency && recipient.currency !== currency;

  return (
    <>
      <PageHeader title="Send money" description="Transfers are atomic and idempotent. All amounts are simulated." />
      <ol className="mb-6 flex flex-wrap gap-2 text-sm" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s.id} aria-current={i === stepIndex ? 'step' : undefined} className={cn('flex items-center gap-2 rounded-full px-3 py-1', i === stepIndex ? 'bg-brand-600 text-white' : i < stepIndex ? 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200' : 'bg-slate-100 text-slate-500 dark:bg-slate-800')}>
            <span className="tabular font-semibold">{i + 1}</span> {s.label}
          </li>
        ))}
      </ol>

      <Card className="mx-auto max-w-xl p-6">
        {step === 'recipient' && (
          <div className="space-y-5">
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                setRecipient(null);
                if (email.trim()) lookup.mutate(email.trim());
              }}
            >
              <Field label="Recipient email" htmlFor="recipient-email" hint="We show the registered name so you can confirm who you are paying.">
                <div className="flex gap-2">
                  <Input id="recipient-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="friend@example.com" autoComplete="off" />
                  <Button type="submit" variant="secondary" loading={lookup.isPending} icon={<Search className="size-4" />}>
                    Find
                  </Button>
                </div>
              </Field>
            </form>
            {formError && <Alert tone="danger">{formError}</Alert>}
            {recipient && (
              <div className="flex items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
                <UserRound className="size-8 text-emerald-600" aria-hidden />
                <div className="flex-1">
                  <p className="font-medium">{recipient.name}</p>
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {recipient.emailMasked} · {recipient.currency} wallet
                  </p>
                </div>
                <Button onClick={() => setStep('amount')} disabled={!!currencyMismatch}>
                  Continue
                </Button>
              </div>
            )}
            {currencyMismatch && <Alert tone="warning">This recipient has a {recipient!.currency} wallet; transfers between different currencies are not supported.</Alert>}
          </div>
        )}

        {step === 'amount' && recipient && (
          <form onSubmit={goToConfirm} className="space-y-5" noValidate>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Sending to <span className="font-medium text-slate-900 dark:text-slate-100">{recipient.name}</span>
            </p>
            {formError && <Alert tone="danger">{formError}</Alert>}
            <Field label={`Amount (${currency})`} htmlFor="amount" hint={balance.data ? `Available: ${formatMinor(balance.data.balance, currency)}` : undefined}>
              <Input id="amount" inputMode="decimal" autoFocus placeholder="0.00" value={amountInput} onChange={(e) => setAmountInput(e.target.value)} className="tabular text-lg" />
            </Field>
            <Field label="Description (optional)" htmlFor="description">
              <Input id="description" maxLength={140} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this for?" />
            </Field>
            <div className="flex justify-between gap-2">
              <Button type="button" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => setStep('recipient')}>
                Back
              </Button>
              <Button type="submit">Review transfer</Button>
            </div>
          </form>
        )}

        {step === 'confirm' && recipient && (
          <div className="space-y-5">
            <div className="text-center">
              <p className="text-sm text-slate-500">You are sending</p>
              <p className="tabular mt-1 text-4xl font-semibold tracking-tight">{formatMinor(minor, currency)}</p>
              <p className="mt-1 text-sm text-slate-500">
                to <span className="font-medium text-slate-900 dark:text-slate-100">{recipient.name}</span>
              </p>
            </div>
            <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
              <div className="flex justify-between px-4 py-2.5">
                <dt className="text-slate-500">Description</dt>
                <dd>{description || '—'}</dd>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <dt className="text-slate-500">Fee</dt>
                <dd>None (simulated)</dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                <dt className="flex items-center gap-1.5 text-slate-500">
                  <KeyRound className="size-3.5" aria-hidden /> Idempotency-Key
                </dt>
                <dd className="truncate font-mono text-xs" title={idempotencyKey ?? ''}>
                  {idempotencyKey}
                </dd>
              </div>
            </dl>
            <p className="flex items-start gap-2 text-xs text-slate-500">
              <FlaskConical className="mt-0.5 size-3.5 shrink-0" aria-hidden /> If the connection drops, retrying reuses this key — the server guarantees you can never be debited twice.
            </p>
            {transfer.isError &&
              (isUncertainOutcome(transfer.error) ? (
                <Alert tone="warning" title="We couldn’t confirm the result">
                  {(transfer.error as ApiError).message} Retrying is safe: it uses the same Idempotency-Key.
                </Alert>
              ) : (
                <Alert tone="danger" title="Transfer not completed">
                  {transfer.error instanceof ApiError ? transfer.error.message : 'The transfer was rejected.'} Nothing was debited.
                </Alert>
              ))}
            <div className="flex justify-between gap-2">
              <Button variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => setStep('amount')} disabled={transfer.isPending}>
                Edit
              </Button>
              <Button icon={<Send className="size-4" />} loading={transfer.isPending} onClick={() => transfer.mutate()}>
                {transfer.isError && isUncertainOutcome(transfer.error) ? 'Retry safely' : 'Confirm & send'}
              </Button>
            </div>
          </div>
        )}

        {step === 'result' && result && (
          <div className="space-y-5 text-center">
            <CheckCircle2 className="mx-auto size-14 text-emerald-500" aria-hidden />
            <div>
              <h2 className="text-xl font-semibold">Transfer complete</h2>
              <p className="mt-1 text-slate-500">
                {result.tx.amountFormatted} sent to {result.tx.to.name}
              </p>
            </div>
            <dl className="rounded-lg bg-slate-50 p-4 text-left text-sm dark:bg-slate-800/60">
              <div className="flex justify-between py-1">
                <dt className="text-slate-500">Reference</dt>
                <dd className="font-mono">{result.tx.reference}</dd>
              </div>
              <div className="flex justify-between py-1">
                <dt className="text-slate-500">Status</dt>
                <dd>{result.tx.status}</dd>
              </div>
            </dl>
            {result.replayed && <Alert tone="info">This result was replayed from your earlier identical request — no second transfer was made.</Alert>}
            <div className="flex justify-center gap-2">
              <Link to={`/app/transactions/${result.tx.id}`} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
                View details
              </Link>
              <Button onClick={restart}>Send another</Button>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}
