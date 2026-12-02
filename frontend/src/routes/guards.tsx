import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../providers/auth';
import { isAdmin } from '../api/types';
import { Spinner } from '../components/ui/primitives';

const FullPageSpinner = () => (
  <div className="grid min-h-screen place-items-center">
    <Spinner className="size-8" label="Restoring your session" />
  </div>
);

/** UI convenience only — every protected API route is enforced by the server. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <FullPageSpinner />;
  if (status === 'anonymous') return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

export function RequireAdmin({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  if (status === 'loading') return <FullPageSpinner />;
  if (status === 'anonymous') return <Navigate to="/login?next=/admin" replace />;
  if (!isAdmin(user?.role)) {
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
        <div>
          <ShieldAlert className="mx-auto size-10 text-rose-500" aria-hidden />
          <h1 className="mt-3 text-xl font-semibold">Administrators only</h1>
          <p className="mt-1 text-sm text-slate-500">Your account does not have access to the admin console.</p>
          <a href="/app" className="mt-4 inline-block text-sm font-medium text-brand-600">
            Back to my wallet
          </a>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

export function GuestOnly({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  if (status === 'loading') return <FullPageSpinner />;
  if (status === 'authenticated') return <Navigate to={isAdmin(user?.role) ? '/admin' : '/app'} replace />;
  return <>{children}</>;
}
