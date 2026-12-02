import { TransactionModel } from '../../src/modules/transactions/transaction.model';
import { UserModel } from '../../src/modules/users/user.model';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, registerUser, type TestUser } from '../helpers/factories';
import { assertLedgerInvariants, balanceOf, deposit, key, transfer } from '../helpers/money';

/**
 * Concurrency tests: requests are fired truly in parallel against a real replica set, so
 * MongoDB write conflicts, retries and conditional updates are exercised for real.
 */
let ctx: TestContext;
beforeAll(async () => {
  ctx = await startTestApp();
});
afterAll(async () => {
  await assertLedgerInvariants();
  await stopTestApp();
});

const statuses = (results: { status: number }[]) =>
  results.reduce<Record<number, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});

describe('concurrent transfers', () => {
  it('₹1,000 balance, two simultaneous ₹800 transfers → exactly one succeeds', async () => {
    const a = await registerUser(ctx);
    const b = await registerUser(ctx);
    const c = await registerUser(ctx);
    await deposit(ctx, a, 100_000);
    const [r1, r2] = await Promise.all([
      transfer(ctx, a, { recipientEmail: b.email, amount: 80_000 }),
      transfer(ctx, a, { recipientEmail: c.email, amount: 80_000 }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 422]);
    expect([r1, r2].find((r) => r.status === 422)!.body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect(await balanceOf(a.walletId)).toBe(20_000);
    expect((await balanceOf(b.walletId)) + (await balanceOf(c.walletId))).toBe(80_000);
  });

  it('30 parallel ₹100 transfers from a ₹1,000 wallet → exactly 10 succeed, never negative', async () => {
    const sender = await registerUser(ctx);
    const recipients: TestUser[] = await Promise.all(Array.from({ length: 3 }, () => registerUser(ctx)));
    await deposit(ctx, sender, 100_000);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => transfer(ctx, sender, { recipientEmail: recipients[i % 3]!.email, amount: 10_000 })),
    );
    expect(statuses(results)).toEqual({ 201: 10, 422: 20 });
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error.code === 'INSUFFICIENT_BALANCE')).toBe(true);
    expect(await balanceOf(sender.walletId)).toBe(0);
    const received = await Promise.all(recipients.map((r) => balanceOf(r.walletId)));
    expect(received.reduce((s, v) => s + v, 0)).toBe(100_000);
    expect(await TransactionModel.countDocuments({ fromWalletId: sender.walletId, type: 'TRANSFER', status: 'COMPLETED' })).toBe(10);
  });

  it('crossing transfers A→B and B→A in parallel conserve money (lock ordering + retries)', async () => {
    const a = await registerUser(ctx);
    const b = await registerUser(ctx);
    await deposit(ctx, a, 500_000);
    await deposit(ctx, b, 500_000);
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        i % 2 === 0
          ? transfer(ctx, a, { recipientEmail: b.email, amount: 1_000 + i })
          : transfer(ctx, b, { recipientEmail: a.email, amount: 2_000 + i }),
      ),
    );
    expect(statuses(results)).toEqual({ 201: 40 });
    const aSent = results.filter((_, i) => i % 2 === 0).reduce((s, _r, j) => s + 1_000 + j * 2, 0);
    const bSent = results.filter((_, i) => i % 2 === 1).reduce((s, _r, j) => s + 2_000 + j * 2 + 1, 0);
    expect(await balanceOf(a.walletId)).toBe(500_000 - aSent + bSent);
    expect(await balanceOf(b.walletId)).toBe(500_000 - bSent + aSent);
  });

  it('many senders paying one recipient concurrently → no lost credit', async () => {
    const shop = await registerUser(ctx);
    const payers = await Promise.all(Array.from({ length: 15 }, () => registerUser(ctx)));
    await Promise.all(payers.map((p) => deposit(ctx, p, 10_000)));
    const results = await Promise.all(payers.map((p) => transfer(ctx, p, { recipientEmail: shop.email, amount: 7_000 })));
    expect(statuses(results)).toEqual({ 201: 15 });
    expect(await balanceOf(shop.walletId)).toBe(15 * 7_000);
  });
});

describe('concurrent duplicates', () => {
  it('20 parallel requests with the same Idempotency-Key → one transfer, the rest replay or are told it is in flight', async () => {
    const a = await registerUser(ctx);
    const b = await registerUser(ctx);
    await deposit(ctx, a, 100_000);
    const k = key();
    const results = await Promise.all(Array.from({ length: 20 }, () => transfer(ctx, a, { recipientEmail: b.email, amount: 5_000 }, k)));
    for (const r of results) {
      expect([201, 409]).toContain(r.status);
      if (r.status === 409) expect(r.body.error.code).toBe('DUPLICATE_REQUEST');
    }
    const ids = new Set(results.filter((r) => r.status === 201).map((r) => r.body.data.id));
    expect(ids.size).toBe(1);
    expect(await TransactionModel.countDocuments({ fromWalletId: a.walletId, type: 'TRANSFER' })).toBe(1);
    expect(await balanceOf(a.walletId)).toBe(95_000);
    expect(await balanceOf(b.walletId)).toBe(5_000);
    // a later retry replays the single result
    const replay = await transfer(ctx, a, { recipientEmail: b.email, amount: 5_000 }, k).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
  });

  it('parallel refunds of the same transfer (different keys) → exactly one refund', async () => {
    const a = await registerUser(ctx);
    const b = await registerUser(ctx);
    await deposit(ctx, a, 50_000);
    const { body } = await transfer(ctx, a, { recipientEmail: b.email, amount: 20_000 }).expect(201);
    await deposit(ctx, b, 100_000); // b could afford several refunds — only one may happen
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        ctx.http.post(`/api/v1/transfers/${body.data.id}/refund-simulation`).set(bearer(b.accessToken)).set('Idempotency-Key', key()).send({}),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 201).every((r) => r.body.error.code === 'ALREADY_REFUNDED')).toBe(true);
    expect(await TransactionModel.countDocuments({ relatedTransactionId: body.data.id, status: 'COMPLETED' })).toBe(1);
    expect(await balanceOf(a.walletId)).toBe(50_000);
  });
});

describe('limits under concurrency', () => {
  it('daily count limit cannot be exceeded by parallel requests', async () => {
    const a = await registerUser(ctx);
    const b = await registerUser(ctx);
    await deposit(ctx, a, 100_000);
    await UserModel.updateOne({ _id: a.id }, { limitsOverride: { dailyCountLimit: 5 } });
    const results = await Promise.all(Array.from({ length: 12 }, () => transfer(ctx, a, { recipientEmail: b.email, amount: 1_000 })));
    expect(statuses(results)).toEqual({ 201: 5, 422: 7 });
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error.code === 'TRANSFER_LIMIT_EXCEEDED')).toBe(true);
    expect(await balanceOf(b.walletId)).toBe(5_000);
  });

  it('daily amount limit cannot be exceeded by parallel requests', async () => {
    const a = await registerUser(ctx);
    const b = await registerUser(ctx);
    await deposit(ctx, a, 100_000);
    await UserModel.updateOne({ _id: a.id }, { limitsOverride: { dailyAmountLimit: 25_000 } });
    const results = await Promise.all(Array.from({ length: 10 }, () => transfer(ctx, a, { recipientEmail: b.email, amount: 10_000 })));
    expect(statuses(results)).toEqual({ 201: 2, 422: 8 });
    expect(await balanceOf(b.walletId)).toBe(20_000);
  });
});
