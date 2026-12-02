import { useState, type ComponentType, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Bell, LogOut, Menu, Moon, ShieldCheck, Sun, Wallet as WalletIcon, X } from 'lucide-react';
import { notificationApi } from '../../api/endpoints';
import { isAdmin } from '../../api/types';
import { qk } from '../../api/query-keys';
import { useAuth } from '../../providers/auth';
import { useSocketStatus } from '../../providers/socket';
import { useTheme } from '../../providers/theme';
import { cn } from '../../lib/utils';
import { SimulationBanner } from '../domain/simulation-banner';

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  end?: boolean;
}

export function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="flex items-center gap-2 font-semibold tracking-tight">
      <span className="grid size-8 place-items-center rounded-lg bg-brand-600 text-white">
        <WalletIcon className="size-4" aria-hidden />
      </span>
      <span>FinFlow</span>
    </Link>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <button onClick={toggle} className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}>
      {theme === 'dark' ? <Sun className="size-5" /> : <Moon className="size-5" />}
    </button>
  );
}

function NotificationBell() {
  const { data } = useQuery({ queryKey: qk.unread, queryFn: notificationApi.unreadCount, refetchInterval: 60_000 });
  const unread = data?.unread ?? 0;
  return (
    <Link to="/app/notifications" className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}>
      <Bell className="size-5" />
      {unread > 0 && (
        <span className="tabular absolute -top-0.5 -right-0.5 grid min-w-5 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-semibold text-white">{unread > 99 ? '99+' : unread}</span>
      )}
    </Link>
  );
}

function SideNav({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  return (
    <nav className="space-y-1 p-3" aria-label="Main">
      {items.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition',
              isActive ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
            )
          }
        >
          <Icon className="size-4" aria-hidden />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Authenticated application shell (user app and admin console share it). */
export function AppShell({ items, title, footer }: { items: NavItem[]; title: string; footer?: ReactNode }) {
  const { user, logout } = useAuth();
  const { connected } = useSocketStatus();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  return (
    <div className="min-h-screen">
      <SimulationBanner />
      <div className="flex">
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex dark:border-slate-800 dark:bg-slate-900">
          <div className="flex h-16 items-center border-b border-slate-200 px-5 dark:border-slate-800">
            <Logo to={items[0]?.to} />
          </div>
          <div className="flex-1 overflow-y-auto">
            <p className="px-6 pt-4 text-xs font-semibold tracking-wider text-slate-400 uppercase">{title}</p>
            <SideNav items={items} />
          </div>
          {footer && <div className="border-t border-slate-200 p-3 dark:border-slate-800">{footer}</div>}
        </aside>

        {open && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            <div className="absolute inset-0 bg-slate-950/50" onClick={() => setOpen(false)} />
            <div className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl dark:bg-slate-900">
              <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
                <Logo to={items[0]?.to} />
                <button onClick={() => setOpen(false)} aria-label="Close menu" className="rounded p-1">
                  <X className="size-5" />
                </button>
              </div>
              <SideNav items={items} onNavigate={() => setOpen(false)} />
              {footer && <div className="border-t border-slate-200 p-3 dark:border-slate-800">{footer}</div>}
            </div>
          </div>
        )}

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/80 px-4 backdrop-blur sm:px-6 dark:border-slate-800 dark:bg-slate-900/80">
            <button className="rounded-lg p-2 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
              <Menu className="size-5" />
            </button>
            <div className="flex-1" />
            <span className="hidden items-center gap-1.5 text-xs text-slate-500 sm:flex" title={connected ? 'Real-time updates connected' : 'Real-time updates disconnected'}>
              <span className={cn('size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-slate-400')} aria-hidden />
              {connected ? 'Live' : 'Offline'}
            </span>
            <ThemeToggle />
            <NotificationBell />
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium leading-tight">{user?.fullName}</p>
              <p className="flex items-center justify-end gap-1 text-xs text-slate-500">
                {isAdmin(user?.role) && <ShieldCheck className="size-3" aria-hidden />}
                {user?.role === 'SUPER_ADMIN' ? 'Super Admin · ' : ''}{user?.email}
              </p>
            </div>
            <button
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label="Sign out"
            >
              <LogOut className="size-5" />
            </button>
          </header>
          <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
