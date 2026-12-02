import { ArrowDownLeft, ArrowUpRight, FlaskConical } from 'lucide-react';
import type { Transaction, TxStatus } from '../../api/types';
import { formatMinor } from '../../lib/money';
import { cn, formatDateTime, humanize } from '../../lib/utils';
import { Badge } from '../ui/primitives';

export function MoneyText({ amount, currency, direction, className }: { amount: number; currency: string; direction?: 'DEBIT' | 'CREDIT' | null; className?: string }) {
  const sign = direction === 'DEBIT' ? -1 : 1;
  return (
    <span
      className={cn(
        'tabular font-semibold',
        direction === 'CREDIT' && 'text-emerald-600 dark:text-emerald-400',
        direction === 'DEBIT' && 'text-slate-900 dark:text-slate-100',
        className,
      )}
    >
      {formatMinor(sign * amount, currency, { sign: direction === 'CREDIT' })}
    </span>
  );
}

const STATUS_TONE: Record<TxStatus, 'success' | 'danger' | 'warning' | 'neutral' | 'info'> = {
  COMPLETED: 'success',
  FAILED: 'danger',
  PROCESSING: 'info',
  PENDING: 'warning',
  CANCELLED: 'neutral',
};

export const StatusBadge = ({ status }: { status: TxStatus }) => <Badge tone={STATUS_TONE[status]}>{humanize(status)}</Badge>;

export const SimulatedBadge = () => (
  <Badge tone="warning" className="uppercase tracking-wide">
    <FlaskConical className="size-3" aria-hidden /> Simulated
  </Badge>
);

export const TYPE_LABEL: Record<Transaction['type'], string> = {
  TRANSFER: 'Transfer',
  DEPOSIT_SIMULATION: 'Deposit',
  WITHDRAWAL_SIMULATION: 'Withdrawal',
  REFUND_SIMULATION: 'Refund',
};

export function TransactionRow({ tx, onClick }: { tx: Transaction; onClick?: () => void }) {
  const incoming = tx.direction === 'CREDIT';
  const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
  const title = tx.counterparty?.name ?? `${tx.from.name} → ${tx.to.name}`;
  return (
    <li>
      <button
        onClick={onClick}
        className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-slate-50 focus-visible:bg-slate-50 dark:hover:bg-slate-800/60"
      >
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', incoming ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300')}>
          <Icon className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium">{title}</span>
            {tx.simulated && <SimulatedBadge />}
          </span>
          <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
            {TYPE_LABEL[tx.type]} · {tx.description || tx.reference} · {formatDateTime(tx.createdAt)}
          </span>
        </span>
        <span className="flex flex-col items-end gap-1">
          <MoneyText amount={tx.amount} currency={tx.currency} direction={tx.status === 'COMPLETED' ? tx.direction : null} />
          {tx.status !== 'COMPLETED' && <StatusBadge status={tx.status} />}
        </span>
      </button>
    </li>
  );
}

export function StatCard({ label, value, hint, icon, tone = 'neutral' }: { label: string; value: string; hint?: string; icon?: React.ReactNode; tone?: 'neutral' | 'success' | 'danger' | 'brand' }) {
  const toneCls = { neutral: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300', success: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300', danger: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300', brand: 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200' }[tone];
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500 dark:text-slate-400">{label}</p>
        {icon && <span className={cn('rounded-lg p-2', toneCls)}>{icon}</span>}
      </div>
      <p className="tabular mt-2 text-2xl font-semibold tracking-tight">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
    </div>
  );
}
