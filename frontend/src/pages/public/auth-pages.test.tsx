import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ApiError } from '../../api/client';
import { LoginPage, RegisterPage } from './auth-pages';

const login = vi.fn();
vi.mock('../../providers/auth', () => ({ useAuth: () => ({ login, register: vi.fn() }) }));

describe('LoginPage', () => {
  it('validates input before calling the API', async () => {
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Enter a valid email')).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
  });

  it('shows the server’s generic credential error and the lockout time', async () => {
    login.mockRejectedValueOnce(new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password'));
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever');
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');

    login.mockRejectedValueOnce(new ApiError(423, 'ACCOUNT_LOCKED', 'locked', { lockedUntil: '2030-01-01T10:00:00.000Z' }));
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText(/your account is locked until/i)).toBeInTheDocument();
  });
});

describe('RegisterPage', () => {
  it('ticks password rules as the user types', async () => {
    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    const rules = screen.getByRole('list', { name: /password requirements/i });
    expect(rules.querySelectorAll('.text-emerald-600')).toHaveLength(0);
    await userEvent.type(screen.getByLabelText('Password'), 'Str0ng#Passw0rd');
    expect(rules.querySelectorAll('.text-emerald-600')).toHaveLength(5);
  });
});
