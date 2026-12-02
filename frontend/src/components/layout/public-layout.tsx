import { Link, NavLink, Outlet } from 'react-router';
import { useAuth } from '../../providers/auth';
import { isAdmin } from '../../api/types';
import { SimulationBanner } from '../domain/simulation-banner';
import { Logo, ThemeToggle } from './shell';

export function PublicLayout() {
  const { status, user } = useAuth();
  const links = [
    { to: '/about', label: 'About' },
    { to: '/contact', label: 'Contact' },
  ];
  return (
    <div className="flex min-h-screen flex-col">
      <SimulationBanner />
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur dark:border-slate-800 dark:bg-slate-950/80">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
          <Logo />
          <nav className="hidden gap-5 text-sm sm:flex" aria-label="Site">
            {links.map((l) => (
              <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? 'font-medium text-brand-600' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white')}>
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex-1" />
          <ThemeToggle />
          {status === 'authenticated' ? (
            <Link to={isAdmin(user?.role) ? '/admin' : '/app'} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
              Open {isAdmin(user?.role) ? 'console' : 'app'}
            </Link>
          ) : (
            <div className="flex items-center gap-2">
              <Link to="/login" className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                Sign in
              </Link>
              <Link to="/register" className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
                Get started
              </Link>
            </div>
          )}
        </div>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 py-8 text-sm text-slate-500 dark:border-slate-800">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 sm:px-6">
          <p>© {new Date().getFullYear()} FinFlow — an engineering demonstration. Not a bank. No real money.</p>
          <nav className="flex gap-4" aria-label="Legal">
            <Link to="/privacy" className="hover:text-slate-900 dark:hover:text-white">
              Privacy
            </Link>
            <Link to="/terms" className="hover:text-slate-900 dark:hover:text-white">
              Terms
            </Link>
            <Link to="/contact" className="hover:text-slate-900 dark:hover:text-white">
              Contact
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
