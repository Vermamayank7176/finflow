/**
 * Page-render smoke test against REAL backend payloads.
 * Fixtures are captured from a running stack (`node scripts/capture-ui-fixtures.mjs`), so every
 * page is rendered with exactly what the API returns. Only the transport (HTTP client + socket)
 * is replaced. A page fails this test if it crashes, renders its error state, or requests an
 * endpoint we have no payload for.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import live from './fixtures/live-api.json';

type Live = { ids: { userId: string; txId: string; reportId: string; user: unknown; admin: unknown }; fixtures: Record<string, unknown> };
const { ids } = live as unknown as Live;

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  const data = (await import('./fixtures/live-api.json')).default as unknown as Live;
  const listeners = new Set<(u: unknown) => void>();
  const lookup = async (url: string) => {
    const key = url.split('?')[0]!;
    if (!(key in data.fixtures)) throw new actual.ApiError(404, 'NO_FIXTURE', `No captured payload for GET ${key}`);
    return structuredClone(data.fixtures[key]);
  };
  return {
    ...actual,
    onSessionChange: (l: (u: unknown) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    refreshSession: async () => {
      listeners.forEach((l) => l((globalThis as { __ffUser?: unknown }).__ffUser));
      return 'fixture-token';
    },
    tokenStore: { get: () => 'fixture-token', set: () => undefined },
    get: lookup,
    getPage: lookup,
    send: vi.fn(async () => ({})),
  };
});

vi.mock('socket.io-client', () => ({
  io: () => ({ on: () => undefined, removeAllListeners: () => undefined, disconnect: () => undefined, connect: () => undefined }),
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => vi.resetModules());

async function renderAppAt(path: string, user: unknown) {
  (globalThis as { __ffUser?: unknown }).__ffUser = user;
  window.history.pushState({}, '', path);
  // Fresh module graph per route: the router is created at import time from window.location.
  const [{ default: App }, { QueryClient, QueryClientProvider }, { AuthProvider }, { SocketProvider }, { ThemeProvider }, { ToastProvider }] = await Promise.all([
    import('../App'),
    import('@tanstack/react-query'),
    import('../providers/auth'),
    import('../providers/socket'),
    import('../providers/theme'),
    import('../components/ui/toast'),
  ]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <SocketProvider>
              <App />
            </SocketProvider>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

const USER_ROUTES: [string, RegExp][] = [
  ['/app', /hello, aarav/i],
  ['/app/wallet', /^wallet$/i],
  ['/app/send', /send money/i],
  ['/app/transactions', /^transactions$/i],
  [`/app/transactions/${ids.txId}`, /transfer ff-/i],
  ['/app/ledger', /^ledger$/i],
  ['/app/notifications', /^notifications$/i],
  ['/app/profile', /^profile$/i],
  ['/app/security', /^security$/i],
];

const ADMIN_ROUTES: [string, RegExp][] = [
  ['/admin', /^overview$/i],
  ['/admin/users', /^users$/i],
  [`/admin/users/${ids.userId}`, /aarav sharma/i],
  ['/admin/wallets', /^wallets$/i],
  ['/admin/transactions', /^transactions$/i],
  [`/admin/transactions/${ids.txId}`, /^ff-/i],
  ['/admin/ledger', /^ledger$/i],
  ['/admin/risk', /risk management/i],
  ['/admin/audit', /audit logs/i],
  ['/admin/reconciliation', /^reconciliation$/i],
  [`/admin/reconciliation/${ids.reportId}`, /full reconciliation/i],
  ['/admin/system', /system monitoring/i],
  ['/admin/settings', /^settings$/i],
];

async function expectHealthyPage(heading: RegExp) {
  expect(await screen.findByRole('heading', { level: 1, name: heading }, { timeout: 5000 })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryAllByLabelText('Loading')).toHaveLength(0), { timeout: 5000 });
  expect(screen.queryByText(/couldn’t load this/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/unexpected application error/i)).not.toBeInTheDocument();
}

describe('user app pages render real API payloads', () => {
  it.each(USER_ROUTES)('%s', async (path, heading) => {
    await renderAppAt(path, ids.user);
    await expectHealthyPage(heading);
  });
});

describe('admin console pages render real API payloads', () => {
  it.each(ADMIN_ROUTES)('%s', async (path, heading) => {
    await renderAppAt(path, ids.admin);
    await expectHealthyPage(heading);
  });
});
