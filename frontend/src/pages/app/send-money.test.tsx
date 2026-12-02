import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import SendMoneyPage, { isUncertainOutcome } from './send-money';

const api = vi.hoisted(() => ({
  lookupRecipient: vi.fn(),
  create: vi.fn(),
  balance: vi.fn(),
}));
vi.mock('../../api/endpoints', () => ({
  userApi: { lookupRecipient: api.lookupRecipient },
  transferApi: { create: api.create },
  walletApi: { balance: api.balance },
}));

const tx = { id: 't1', reference: 'FF-20261201-ABCDEFGH', status: 'COMPLETED', amountFormatted: '₹250.50', to: { name: 'Ravi Kumar', walletId: 'w2' } };

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SendMoneyPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

async function goToConfirm() {
  renderPage();
  await userEvent.type(screen.getByLabelText('Recipient email'), 'ravi@example.com');
  await userEvent.click(screen.getByRole('button', { name: /find/i }));
  await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
  await userEvent.type(screen.getByLabelText(/amount/i), '250.50');
  await userEvent.click(screen.getByRole('button', { name: /review transfer/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.balance.mockResolvedValue({ balance: 100_000, currency: 'INR', balanceFormatted: '₹1,000.00' });
  api.lookupRecipient.mockResolvedValue({ walletId: 'w2', fullName: 'Ravi Kumar', emailMasked: 'ra***vi@example.com', currency: 'INR' });
});

describe('Send money flow', () => {
  it('converts the amount to integer minor units and shows the Idempotency-Key before sending', async () => {
    api.create.mockResolvedValue({ data: tx, replayed: false });
    await goToConfirm();
    expect(screen.getByText('₹250.50')).toBeInTheDocument();
    expect(screen.getByText(/idempotency-key/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /confirm & send/i }));
    expect(await screen.findByText('Transfer complete')).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledWith({ recipientWalletId: 'w2', amount: 25_050, currency: 'INR', description: undefined }, expect.any(String));
  });

  it('after a network failure, "Retry safely" reuses the SAME Idempotency-Key', async () => {
    api.create.mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'Cannot reach FinFlow right now.')).mockResolvedValueOnce({ data: tx, replayed: true });
    await goToConfirm();
    await userEvent.click(screen.getByRole('button', { name: /confirm & send/i }));
    expect(await screen.findByText(/couldn’t confirm the result/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /retry safely/i }));
    expect(await screen.findByText(/replayed from your earlier identical request/i)).toBeInTheDocument();
    const [first, second] = api.create.mock.calls;
    expect(second![1]).toBe(first![1]);
  });

  it('treats business rejections as definitive (no retry button)', async () => {
    api.create.mockRejectedValueOnce(new ApiError(422, 'INSUFFICIENT_BALANCE', 'Insufficient balance for this transaction'));
    await goToConfirm();
    await userEvent.click(screen.getByRole('button', { name: /confirm & send/i }));
    expect(await screen.findByText(/transfer not completed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry safely/i })).not.toBeInTheDocument();
  });

  it('rejects invalid amounts on the client before any request', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText('Recipient email'), 'ravi@example.com');
    await userEvent.click(screen.getByRole('button', { name: /find/i }));
    await userEvent.click(await screen.findByRole('button', { name: /continue/i }));
    await userEvent.type(screen.getByLabelText(/amount/i), '12.345');
    await userEvent.click(screen.getByRole('button', { name: /review transfer/i }));
    expect(await screen.findByText(/at most 2 decimal places/i)).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('classifies uncertain vs definitive outcomes', () => {
    expect(isUncertainOutcome(new ApiError(0, 'NETWORK_ERROR', ''))).toBe(true);
    expect(isUncertainOutcome(new ApiError(503, 'REQUEST_TIMEOUT', ''))).toBe(true);
    expect(isUncertainOutcome(new ApiError(409, 'DUPLICATE_REQUEST', ''))).toBe(true);
    expect(isUncertainOutcome(new ApiError(422, 'TRANSFER_LIMIT_EXCEEDED', ''))).toBe(false);
  });
});
