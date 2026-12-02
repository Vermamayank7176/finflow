import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { RequireAdmin, RequireAuth } from './guards';

const authState = vi.hoisted(() => ({ status: 'anonymous', user: null as null | { role: string } }));
vi.mock('../providers/auth', () => ({ useAuth: () => authState }));

const renderAt = (path: string, element: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<p>login page</p>} />
        <Route path="*" element={element} />
      </Routes>
    </MemoryRouter>,
  );

describe('route guards (UI convenience; the server enforces access)', () => {
  it('sends anonymous visitors to login', () => {
    Object.assign(authState, { status: 'anonymous', user: null });
    renderAt('/app/wallet', <RequireAuth><p>secret wallet</p></RequireAuth>);
    expect(screen.getByText('login page')).toBeInTheDocument();
    expect(screen.queryByText('secret wallet')).not.toBeInTheDocument();
  });

  it('shows a spinner while the session is being restored', () => {
    Object.assign(authState, { status: 'loading', user: null });
    renderAt('/app', <RequireAuth><p>secret</p></RequireAuth>);
    expect(screen.getByRole('status', { name: /restoring your session/i })).toBeInTheDocument();
  });

  it('blocks non-admins from the console and lets admins and super admins in', () => {
    Object.assign(authState, { status: 'authenticated', user: { role: 'USER' } });
    const { unmount } = renderAt('/admin', <RequireAdmin><p>console</p></RequireAdmin>);
    expect(screen.getByText(/administrators only/i)).toBeInTheDocument();
    unmount();
    Object.assign(authState, { status: 'authenticated', user: { role: 'ADMIN' } });
    const admin = renderAt('/admin', <RequireAdmin><p>console</p></RequireAdmin>);
    expect(screen.getByText('console')).toBeInTheDocument();
    admin.unmount();
    Object.assign(authState, { status: 'authenticated', user: { role: 'SUPER_ADMIN' } });
    renderAt('/admin', <RequireAdmin><p>console</p></RequireAdmin>);
    expect(screen.getByText('console')).toBeInTheDocument();
  });
});
