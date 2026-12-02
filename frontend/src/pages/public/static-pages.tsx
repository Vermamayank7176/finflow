import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { GitBranch, Mail } from 'lucide-react';

function Prose({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <div className="mt-6 space-y-4 leading-7 text-slate-700 dark:text-slate-300 [&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-slate-900 dark:[&_h2]:text-slate-100 [&_li]:ml-5 [&_li]:list-disc">
        {children}
      </div>
    </article>
  );
}

export const AboutPage = () => (
  <Prose title="About FinFlow">
    <p>
      FinFlow is an engineering demonstration of a distributed payment and wallet platform. It exists to show — and let you inspect — how a backend keeps money correct under real-world conditions: concurrent
      requests, retries, crashes and partial failures.
    </p>
    <h2>What it demonstrates</h2>
    <ul>
      <li>Atomic wallet-to-wallet transfers using MongoDB multi-document transactions on a replica set.</li>
      <li>Concurrency control with conditional atomic updates, optimistic versioning and transient-error retries.</li>
      <li>An immutable double-entry ledger that is the authoritative record of every balance.</li>
      <li>Idempotent APIs, a transactional outbox, Kafka consumers, Redis caching and Socket.IO notifications.</li>
      <li>Reconciliation, audit logging, risk flags and a full administration console.</li>
    </ul>
    <h2>What it is not</h2>
    <p>FinFlow is not a bank, payment service or regulated financial product. It never connects to real banks or payment networks, and all money is simulated.</p>
  </Prose>
);

export const ContactPage = () => (
  <Prose title="Contact">
    <p>FinFlow is a demonstration project, so there is no customer support desk. For questions about the engineering, use the channels below.</p>
    <div className="not-prose mt-6 grid gap-4 sm:grid-cols-2">
      <a href="mailto:maintainer@finflow.local" className="flex items-center gap-3 rounded-xl border border-slate-200 p-5 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900">
        <Mail className="size-5 text-brand-600" aria-hidden />
        <span>
          <span className="block font-medium">Email the maintainer</span>
          <span className="text-sm text-slate-500">maintainer@finflow.local</span>
        </span>
      </a>
      <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-5 dark:border-slate-800">
        <GitBranch className="size-5 text-brand-600" aria-hidden />
        <span>
          <span className="block font-medium">Open an issue</span>
          <span className="text-sm text-slate-500">in the project repository</span>
        </span>
      </div>
    </div>
  </Prose>
);

export const PrivacyPage = () => (
  <Prose title="Privacy policy">
    <p>This demo stores only what it needs to function: your name, email address, a bcrypt hash of your password, simulated wallet data, notifications and security audit records.</p>
    <h2>What we never store</h2>
    <ul>
      <li>Plain-text passwords or refresh tokens (refresh tokens are stored only as SHA-256 hashes).</li>
      <li>Real bank, card or payment details — FinFlow cannot accept them.</li>
    </ul>
    <h2>Cookies</h2>
    <p>We use a strictly necessary HttpOnly cookie for your session and a CSRF-protection cookie. There are no analytics or advertising cookies.</p>
    <h2>Retention</h2>
    <p>Demo data may be reset at any time. Audit records are append-only for the lifetime of a deployment.</p>
  </Prose>
);

export const TermsPage = () => (
  <Prose title="Terms and conditions">
    <p>By using FinFlow you acknowledge that it is a software demonstration. Balances, transfers, deposits, withdrawals and refunds are simulated and have no monetary value.</p>
    <ul>
      <li>Do not enter real financial information.</li>
      <li>The service is provided “as is”, without warranty, and may be reset or taken offline at any time.</li>
      <li>FinFlow makes no claim of regulatory compliance or fitness to operate a financial service.</li>
    </ul>
  </Prose>
);

export const NotFoundPage = () => (
  <div className="grid min-h-[60vh] place-items-center px-4 text-center">
    <div>
      <p className="text-sm font-semibold text-brand-600">404</p>
      <h1 className="mt-2 text-2xl font-semibold">Page not found</h1>
      <p className="mt-2 text-slate-500">The page you’re looking for doesn’t exist.</p>
      <Link to="/" className="mt-6 inline-block rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white">
        Go home
      </Link>
    </div>
  </div>
);
