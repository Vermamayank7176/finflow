import { FlaskConical } from 'lucide-react';

/** Persistent reminder: this is a demo — no real money moves. */
export const SimulationBanner = () => (
  <div className="flex items-center justify-center gap-2 bg-amber-100 px-4 py-1.5 text-center text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
    <FlaskConical className="size-3.5" aria-hidden />
    Demonstration platform — all balances, transfers, deposits and refunds are simulated. No real money is involved.
  </div>
);
