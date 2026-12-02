import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import {
  ArrowLeftRight,
  Bell,
  BookOpenCheck,
  FileClock,
  Gauge,
  KeyRound,
  LayoutDashboard,
  ListOrdered,
  Scale,
  Send,
  Server,
  Settings,
  ShieldAlert,
  UserRound,
  Users,
  Wallet,
} from 'lucide-react';
import { AppShell, type NavItem } from './components/layout/shell';
import { PublicLayout } from './components/layout/public-layout';
import { GuestOnly, RequireAdmin, RequireAuth } from './routes/guards';
import { Spinner } from './components/ui/primitives';
import Landing from './pages/public/landing';
import { LoginPage, RegisterPage } from './pages/public/auth-pages';
import { AboutPage, ContactPage, NotFoundPage, PrivacyPage, TermsPage } from './pages/public/static-pages';

// Route-level code splitting: the admin console never ships to regular users' first load.
const Dashboard = lazy(() => import('./pages/app/dashboard'));
const WalletPage = lazy(() => import('./pages/app/wallet'));
const SendMoney = lazy(() => import('./pages/app/send-money'));
const Ledger = lazy(() => import('./pages/app/ledger'));
const Notifications = lazy(() => import('./pages/app/notifications'));
const Transactions = lazy(() => import('./pages/app/transactions').then((m) => ({ default: m.TransactionsPage })));
const TransactionDetail = lazy(() => import('./pages/app/transactions').then((m) => ({ default: m.TransactionDetailPage })));
const Profile = lazy(() => import('./pages/app/account').then((m) => ({ default: m.ProfilePage })));
const Security = lazy(() => import('./pages/app/account').then((m) => ({ default: m.SecurityPage })));
const AdminOverview = lazy(() => import('./pages/admin/overview'));
const AdminUsers = lazy(() => import('./pages/admin/users').then((m) => ({ default: m.AdminUsersPage })));
const AdminUserDetail = lazy(() => import('./pages/admin/users').then((m) => ({ default: m.AdminUserDetailPage })));
const AdminWallets = lazy(() => import('./pages/admin/money').then((m) => ({ default: m.AdminWalletsPage })));
const AdminTransactions = lazy(() => import('./pages/admin/money').then((m) => ({ default: m.AdminTransactionsPage })));
const AdminTransactionDetail = lazy(() => import('./pages/admin/money').then((m) => ({ default: m.AdminTransactionDetailPage })));
const AdminLedger = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminLedgerPage })));
const AdminRisk = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminRiskPage })));
const AdminAudit = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminAuditPage })));
const AdminReconciliation = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminReconciliationPage })));
const AdminReport = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminReconciliationReportPage })));
const AdminSystem = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminSystemPage })));
const AdminSettings = lazy(() => import('./pages/admin/ops').then((m) => ({ default: m.AdminSettingsPage })));

const page = (node: ReactNode) => (
  <Suspense fallback={<div className="grid min-h-[40vh] place-items-center"><Spinner className="size-7" /></div>}>{node}</Suspense>
);

const USER_NAV: NavItem[] = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/wallet', label: 'Wallet', icon: Wallet },
  { to: '/app/send', label: 'Send money', icon: Send },
  { to: '/app/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/app/ledger', label: 'Ledger', icon: BookOpenCheck },
  { to: '/app/notifications', label: 'Notifications', icon: Bell },
  { to: '/app/profile', label: 'Profile', icon: UserRound },
  { to: '/app/security', label: 'Security', icon: KeyRound },
];

const ADMIN_NAV: NavItem[] = [
  { to: '/admin', label: 'Overview', icon: Gauge, end: true },
  { to: '/admin/users', label: 'Users', icon: Users },
  { to: '/admin/wallets', label: 'Wallets', icon: Wallet },
  { to: '/admin/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/admin/ledger', label: 'Ledger', icon: ListOrdered },
  { to: '/admin/risk', label: 'Risk', icon: ShieldAlert },
  { to: '/admin/audit', label: 'Audit logs', icon: FileClock },
  { to: '/admin/reconciliation', label: 'Reconciliation', icon: Scale },
  { to: '/admin/system', label: 'System', icon: Server },
  { to: '/admin/settings', label: 'Settings', icon: Settings },
];

const router = createBrowserRouter([
  {
    element: <PublicLayout />,
    children: [
      { path: '/', element: <Landing /> },
      { path: '/about', element: <AboutPage /> },
      { path: '/contact', element: <ContactPage /> },
      { path: '/privacy', element: <PrivacyPage /> },
      { path: '/terms', element: <TermsPage /> },
      { path: '/login', element: <GuestOnly><LoginPage /></GuestOnly> },
      { path: '/register', element: <GuestOnly><RegisterPage /></GuestOnly> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/app',
    element: <RequireAuth><AppShell items={USER_NAV} title="My wallet" /></RequireAuth>,
    children: [
      { index: true, element: page(<Dashboard />) },
      { path: 'wallet', element: page(<WalletPage />) },
      { path: 'send', element: page(<SendMoney />) },
      { path: 'transactions', element: page(<Transactions />) },
      { path: 'transactions/:id', element: page(<TransactionDetail />) },
      { path: 'ledger', element: page(<Ledger />) },
      { path: 'notifications', element: page(<Notifications />) },
      { path: 'profile', element: page(<Profile />) },
      { path: 'security', element: page(<Security />) },
    ],
  },
  {
    path: '/admin',
    element: <RequireAdmin><AppShell items={ADMIN_NAV} title="Administration" footer={<a href="/app" className="block rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">← My wallet</a>} /></RequireAdmin>,
    children: [
      { index: true, element: page(<AdminOverview />) },
      { path: 'users', element: page(<AdminUsers />) },
      { path: 'users/:id', element: page(<AdminUserDetail />) },
      { path: 'wallets', element: page(<AdminWallets />) },
      { path: 'transactions', element: page(<AdminTransactions />) },
      { path: 'transactions/:id', element: page(<AdminTransactionDetail />) },
      { path: 'ledger', element: page(<AdminLedger />) },
      { path: 'risk', element: page(<AdminRisk />) },
      { path: 'audit', element: page(<AdminAudit />) },
      { path: 'reconciliation', element: page(<AdminReconciliation />) },
      { path: 'reconciliation/:id', element: page(<AdminReport />) },
      { path: 'system', element: page(<AdminSystem />) },
      { path: 'settings', element: page(<AdminSettings />) },
      { path: '*', element: <Navigate to="/admin" replace /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
