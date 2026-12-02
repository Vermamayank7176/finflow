import { Link } from 'react-router';
import { Activity, ArrowRight, BookCheck, Fingerprint, Layers, Repeat2, ShieldCheck, Zap } from 'lucide-react';

const features = [
  { icon: Layers, title: 'Double-entry ledger', text: 'Every simulated rupee is posted as a balanced debit and credit. Ledger entries are append-only and immutable.' },
  { icon: ShieldCheck, title: 'Atomic, concurrency-safe transfers', text: 'MongoDB multi-document transactions and conditional updates guarantee no overspending, even under parallel requests.' },
  { icon: Repeat2, title: 'Idempotent by design', text: 'Retry safely. The same Idempotency-Key always returns the original result — never a second debit.' },
  { icon: Zap, title: 'Event-driven', text: 'A transactional outbox relays events to Kafka for real-time notifications, risk scoring and analytics.' },
  { icon: BookCheck, title: 'Continuous reconciliation', text: 'Scheduled checks prove every wallet balance equals its ledger, and every transaction balances.' },
  { icon: Fingerprint, title: 'Security first', text: 'HttpOnly refresh-token rotation with reuse detection, CSRF protection, RBAC, rate limiting and audit logs.' },
];

export default function Landing() {
  return (
    <div>
      <section className="relative overflow-hidden">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:py-28">
          <div className="max-w-3xl">
            <p className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 dark:border-brand-900 dark:bg-brand-900/30 dark:text-brand-200">
              <Activity className="size-3.5" aria-hidden /> Distributed payment & wallet platform — demo
            </p>
            <h1 className="mt-6 text-4xl font-semibold tracking-tight sm:text-5xl">Move simulated money with real-world engineering guarantees.</h1>
            <p className="mt-5 text-lg text-slate-600 dark:text-slate-300">
              FinFlow is a full-stack wallet platform built to demonstrate financial correctness: ACID transfers, double-entry accounting, idempotency, Kafka events and reconciliation. Nothing here touches a real bank.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link to="/register" className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-5 py-3 font-medium text-white shadow-sm hover:bg-brand-700">
                Create a demo wallet <ArrowRight className="size-4" aria-hidden />
              </Link>
              <Link to="/login" className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-5 py-3 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-900">
                Sign in
              </Link>
            </div>
          </div>
        </div>
      </section>
      <section className="border-t border-slate-200 bg-white py-16 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-3">
          {features.map(({ icon: Icon, title, text }) => (
            <div key={title} className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <span className="grid size-10 place-items-center rounded-lg bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200">
                <Icon className="size-5" aria-hidden />
              </span>
              <h2 className="mt-4 font-semibold">{title}</h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{text}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
