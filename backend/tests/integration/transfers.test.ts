import { LedgerEntryModel } from '../../src/modules/ledger/ledger.model';
import { TransactionModel } from '../../src/modules/transactions/transaction.model';
import { WalletModel } from '../../src/modules/wallets/wallet.model';
import { UserModel } from '../../src/modules/users/user.model';
import { OutboxEventModel } from '../../src/modules/outbox/outbox.model';
import { AuditLogModel } from '../../src/modules/audit/audit.model';
import { IdempotencyRecordModel } from '../../src/modules/idempotency/idempotency.model';
import { ledgerService } from '../../src/modules/ledger';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, registerUser, type TestUser } from '../helpers/factories';
import { assertLedgerInvariants, balanceOf, deposit, key, transfer } from '../helpers/money';

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  ctx = await startTestApp();
});
afterAll(async () => {
  await assertLedgerInvariants();
  await stopTestApp();
});
beforeEach(async () => {
  alice = await registerUser(ctx, { fullName: 'Alice Sender' });
  bob = await registerUser(ctx, { fullName: 'Bob Receiver' });
  await deposit(ctx, alice, 100_000); // ₹1,000.00
});

describe('transfer — happy path', () => {
  it('moves money atomically with a balanced double-entry posting', async () => {
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 25_050, description: 'Dinner' }).expect(201);
    const tx = res.body.data;
    expect(tx).toMatchObject({ type: 'TRANSFER', status: 'COMPLETED', amount: 25_050, currency: 'INR', direction: 'DEBIT', simulated: false });
    expect(tx.amountFormatted).toBe('₹250.50');
    expect(tx.counterparty).toMatchObject({ name: 'Bob Receiver', walletId: bob.walletId });
    expect(tx.reference).toMatch(/^FF-\d{8}-[0-9A-Z]{8}$/);

    expect(await balanceOf(alice.walletId)).toBe(74_950);
    expect(await balanceOf(bob.walletId)).toBe(25_050);

    const entries = await LedgerEntryModel.find({ transactionId: tx.id }).lean();
    expect(entries).toHaveLength(2);
    const debit = entries.find((e) => e.direction === 'DEBIT')!;
    const credit = entries.find((e) => e.direction === 'CREDIT')!;
    expect(debit).toMatchObject({ amount: 25_050, balanceAfter: 74_950, sequence: 2 });
    expect(debit.walletId.toString()).toBe(alice.walletId);
    expect(credit).toMatchObject({ amount: 25_050, balanceAfter: 25_050, sequence: 1 });
    expect(credit.walletId.toString()).toBe(bob.walletId);

    expect(await OutboxEventModel.countDocuments({ eventType: 'TRANSFER_COMPLETED', 'payload.payload.transactionId': tx.id })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'TRANSFER_COMPLETED', targetId: tx.id })).toBe(1);
  });

  it('accepts a recipient wallet id and shows the transfer to both parties with their own perspective', async () => {
    const res = await transfer(ctx, alice, { recipientWalletId: bob.walletId, amount: 1_000 }).expect(201);
    const id = res.body.data.id;
    const asBob = await ctx.http.get(`/api/v1/transfers/${id}`).set(bearer(bob.accessToken)).expect(200);
    expect(asBob.body.data).toMatchObject({ direction: 'CREDIT', counterparty: { name: 'Alice Sender' }, refundable: true });
    expect(asBob.body.data.ledgerEntries).toHaveLength(1);
    expect(asBob.body.data.ledger).toEqual({ totalDebit: 1_000, totalCredit: 1_000, balanced: true });
    const asAlice = await ctx.http.get(`/api/v1/transfers/${id}`).set(bearer(alice.accessToken)).expect(200);
    expect(asAlice.body.data).toMatchObject({ direction: 'DEBIT', refundable: false });
  });
});

describe('transfer — financial validation', () => {
  it.each([
    ['zero', 0],
    ['negative', -500],
    ['decimal', 100.5],
    ['string', '100'],
    ['huge', Number.MAX_SAFE_INTEGER + 2],
  ])('rejects %s amounts with INVALID_AMOUNT and moves nothing', async (_label, amount) => {
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_AMOUNT');
    expect(await balanceOf(alice.walletId)).toBe(100_000);
  });

  it('rejects unsupported currencies', async () => {
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100, currency: 'EUR' }).expect(400);
    expect(res.body.error.code).toBe('INVALID_CURRENCY');
  });

  it('rejects currency mismatch and records a FAILED transaction', async () => {
    const usd = await registerUser(ctx, { currency: 'USD' });
    const res = await transfer(ctx, alice, { recipientEmail: usd.email, amount: 1_000 }).expect(422);
    expect(res.body.error.code).toBe('CURRENCY_MISMATCH');
    const failed = await TransactionModel.findOne({ fromWalletId: alice.walletId, status: 'FAILED' }).lean();
    expect(failed).toMatchObject({ failureCode: 'CURRENCY_MISMATCH' });
    expect(await LedgerEntryModel.countDocuments({ transactionId: failed!._id })).toBe(0);
  });

  it('rejects insufficient balance without any partial write', async () => {
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100_001 }).expect(422);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_BALANCE', details: { available: 100_000, requested: 100_001 } });
    expect(await balanceOf(alice.walletId)).toBe(100_000);
    expect(await balanceOf(bob.walletId)).toBe(0);
    const failed = await TransactionModel.findOne({ fromWalletId: alice.walletId, type: 'TRANSFER' }).lean();
    expect(failed).toMatchObject({ status: 'FAILED', failureCode: 'INSUFFICIENT_BALANCE' });
    expect(await OutboxEventModel.countDocuments({ eventType: 'TRANSFER_FAILED', 'payload.payload.transactionId': failed!._id.toString() })).toBe(1);
  });

  it('rejects self-transfer and unknown recipients', async () => {
    expect((await transfer(ctx, alice, { recipientEmail: alice.email, amount: 100 }).expect(422)).body.error.code).toBe('SELF_TRANSFER_NOT_ALLOWED');
    expect((await transfer(ctx, alice, { recipientWalletId: alice.walletId, amount: 100 }).expect(422)).body.error.code).toBe('SELF_TRANSFER_NOT_ALLOWED');
    expect((await transfer(ctx, alice, { recipientEmail: 'nobody@example.com', amount: 100 }).expect(404)).body.error.code).toBe('RECIPIENT_NOT_FOUND');
  });

  it('requires exactly one recipient identifier', async () => {
    await transfer(ctx, alice, { amount: 100 }).expect(400);
    await transfer(ctx, alice, { recipientEmail: bob.email, recipientWalletId: bob.walletId, amount: 100 }).expect(400);
  });

  it('blocks frozen senders and frozen / suspended recipients', async () => {
    await WalletModel.updateOne({ _id: alice.walletId }, { status: 'FROZEN' });
    expect((await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(422)).body.error.code).toBe('WALLET_FROZEN');
    await WalletModel.updateOne({ _id: alice.walletId }, { status: 'ACTIVE' });

    await WalletModel.updateOne({ _id: bob.walletId }, { status: 'FROZEN' });
    expect((await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(422)).body.error.code).toBe('RECIPIENT_UNAVAILABLE');
    await WalletModel.updateOne({ _id: bob.walletId }, { status: 'ACTIVE' });

    await UserModel.updateOne({ _id: bob.id }, { status: 'SUSPENDED' });
    expect((await transfer(ctx, alice, { recipientWalletId: bob.walletId, amount: 100 }).expect(422)).body.error.code).toBe('RECIPIENT_UNAVAILABLE');
    expect(await balanceOf(alice.walletId)).toBe(100_000);
  });
});

describe('transfer — idempotency', () => {
  it('requires a well-formed Idempotency-Key', async () => {
    const missing = await ctx.http.post('/api/v1/transfers').set(bearer(alice.accessToken)).send({ recipientEmail: bob.email, amount: 100, currency: 'INR' }).expect(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const bad = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }, 'bad key!').expect(400);
    expect(bad.body.error.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  it('replays the original result for a retried request and moves money once', async () => {
    const k = key();
    const first = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_000 }, k).expect(201);
    const second = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_000 }, k).expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data).toEqual(first.body.data);
    expect(await balanceOf(alice.walletId)).toBe(95_000);
    expect(await TransactionModel.countDocuments({ fromWalletId: alice.walletId, type: 'TRANSFER' })).toBe(1);
  });

  it('rejects reuse of a key with a different payload', async () => {
    const k = key();
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_000 }, k).expect(201);
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 6_000 }, k).expect(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('replays failures deterministically', async () => {
    const k = key();
    const first = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 500_000 }, k).expect(422);
    await deposit(ctx, alice, 1_000_000); // even after funding, the same key replays the original failure
    const second = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 500_000 }, k).expect(422);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.error).toEqual(first.body.error);
  });

  it('keys are scoped per user', async () => {
    const k = key();
    await deposit(ctx, bob, 10_000);
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }, k).expect(201);
    const res = await transfer(ctx, bob, { recipientEmail: alice.email, amount: 1_000 }, k).expect(201);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
  });
});

describe('transfer — rollback and crash recovery', () => {
  it('rolls back every write if a step inside the transaction fails, then resumes on retry with the same key', async () => {
    const spy = jest.spyOn(ledgerService, 'postDoubleEntry').mockRejectedValueOnce(new Error('simulated storage failure'));
    const k = key();
    const failed = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 7_000 }, k);
    expect(failed.status).toBe(500);
    expect(failed.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    spy.mockRestore();

    // nothing moved, no postings, record left PROCESSING (not COMPLETED, not FAILED)
    expect(await balanceOf(alice.walletId)).toBe(100_000);
    expect(await balanceOf(bob.walletId)).toBe(0);
    const tx = await TransactionModel.findOne({ fromWalletId: alice.walletId, type: 'TRANSFER' }).lean();
    expect(tx!.status).toBe('PROCESSING');
    expect(await LedgerEntryModel.countDocuments({ transactionId: tx!._id })).toBe(0);

    // the client retries with the SAME key → the same transaction document completes exactly once
    const retried = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 7_000 }, k).expect(201);
    expect(retried.body.data.id).toBe(tx!._id.toString());
    expect(await TransactionModel.countDocuments({ fromWalletId: alice.walletId, type: 'TRANSFER' })).toBe(1);
    expect(await balanceOf(alice.walletId)).toBe(93_000);
    const record = await IdempotencyRecordModel.findOne({ key: k }).lean();
    expect(record).toMatchObject({ status: 'COMPLETED', attempts: 2 });
  });
});

describe('transfer limits', () => {
  it('enforces the per-transaction maximum (stricter for new accounts)', async () => {
    await deposit(ctx, alice, 1_000_000);
    await deposit(ctx, alice, 1_000_000);
    await deposit(ctx, alice, 1_000_000);
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 2_600_000 }).expect(422);
    expect(res.body.error).toMatchObject({ code: 'TRANSFER_LIMIT_EXCEEDED', details: { limit: 'MAX_AMOUNT', newAccount: true } });
  });

  it('enforces the minimum amount', async () => {
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 99 }).expect(422);
    expect(res.body.error.details.limit).toBe('MIN_AMOUNT');
  });

  it('enforces per-user daily count overrides', async () => {
    await UserModel.updateOne({ _id: alice.id }, { limitsOverride: { dailyCountLimit: 2 } });
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(201);
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(201);
    const third = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(422);
    expect(third.body.error.details.limit).toBe('DAILY_COUNT');
    expect(await balanceOf(alice.walletId)).toBe(99_800);
  });

  it('enforces the daily amount limit across transfers', async () => {
    await UserModel.updateOne({ _id: alice.id }, { limitsOverride: { dailyAmountLimit: 30_000 } });
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 20_000 }).expect(201);
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 15_000 }).expect(422);
    expect(res.body.error.details).toMatchObject({ limit: 'DAILY_AMOUNT', usedToday: 20_000 });
  });
});

describe('history, detail and access control', () => {
  it('paginates, filters and searches my transactions', async () => {
    for (const amount of [1_000, 2_000, 3_000]) await transfer(ctx, alice, { recipientEmail: bob.email, amount, description: `rent ${amount}` }).expect(201);
    const page1 = await ctx.http.get('/api/v1/wallet/transactions').query({ limit: 2 }).set(bearer(alice.accessToken)).expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.pagination).toMatchObject({ page: 1, limit: 2, total: 4, totalPages: 2 }); // 3 transfers + 1 deposit
    const sent = await ctx.http.get('/api/v1/transfers').query({ direction: 'SENT', sortBy: 'amount', sortOrder: 'asc' }).set(bearer(alice.accessToken)).expect(200);
    expect(sent.body.data.map((t: { amount: number }) => t.amount)).toEqual([1_000, 2_000, 3_000]);
    const search = await ctx.http.get('/api/v1/wallet/transactions').query({ search: 'rent 2000' }).set(bearer(alice.accessToken)).expect(200);
    expect(search.body.data).toHaveLength(1);
    const deposits = await ctx.http.get('/api/v1/wallet/transactions').query({ type: 'DEPOSIT_SIMULATION' }).set(bearer(alice.accessToken)).expect(200);
    expect(deposits.body.data[0]).toMatchObject({ simulated: true, direction: 'CREDIT' });
    const ref = sent.body.data[0].reference as string;
    const byRef = await ctx.http.get('/api/v1/wallet/transactions').query({ search: ref.slice(0, 14) }).set(bearer(alice.accessToken)).expect(200);
    expect(byRef.body.data.some((t: { reference: string }) => t.reference === ref)).toBe(true);
  });

  it('hides other users’ transactions (404, not 403)', async () => {
    const mallory = await registerUser(ctx, { fullName: 'Mallory' });
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    const res = await ctx.http.get(`/api/v1/transfers/${body.data.id}`).set(bearer(mallory.accessToken)).expect(404);
    expect(res.body.error.code).toBe('TRANSACTION_NOT_FOUND');
    await ctx.http.get(`/api/v1/transfers/${body.data.id}/status`).set(bearer(mallory.accessToken)).expect(404);
    const status = await ctx.http.get(`/api/v1/transfers/${body.data.id}/status`).set(bearer(alice.accessToken)).expect(200);
    expect(status.body.data.status).toBe('COMPLETED');
  });

  it('serves my ledger, balance and a summary that proves snapshot == ledger', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 10_000 }).expect(201);
    const ledger = await ctx.http.get('/api/v1/wallet/ledger').set(bearer(alice.accessToken)).expect(200);
    expect(ledger.body.data.map((e: { sequence: number }) => e.sequence)).toEqual([2, 1]);
    expect(ledger.body.data[0]).toMatchObject({ direction: 'DEBIT', amount: 10_000, balanceAfter: 90_000 });
    const balance = await ctx.http.get('/api/v1/wallet/balance').set(bearer(alice.accessToken)).expect(200);
    expect(balance.headers['cache-control']).toBe('no-store');
    expect(balance.body.data).toMatchObject({ balance: 90_000, balanceFormatted: '₹900.00' });
    const summary = await ctx.http.get('/api/v1/wallet/summary').set(bearer(alice.accessToken)).expect(200);
    expect(summary.body.data.ledger).toMatchObject({ ledgerBalance: 90_000, totalCredits: 100_000, totalDebits: 10_000, snapshotMatchesLedger: true });
    expect(summary.body.data.usageToday).toMatchObject({ outgoingAmount: 10_000, outgoingCount: 1 });
  });

  it('lists recent recipients', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    const res = await ctx.http.get('/api/v1/transfers/recipients/recent').set(bearer(alice.accessToken)).expect(200);
    expect(res.body.data[0]).toMatchObject({ walletId: bob.walletId, name: 'Bob Receiver', transfers: 1 });
  });
});

describe('simulated deposit / withdrawal', () => {
  it('posts deposits against the settlement wallet so total balances net to zero', async () => {
    const system = await WalletModel.findOne({ type: 'SYSTEM', currency: 'INR' }).lean();
    expect(system!.balance).toBeLessThan(0);
    const res = await deposit(ctx, bob, 12_345);
    expect(res.body.data).toMatchObject({ type: 'DEPOSIT_SIMULATION', simulated: true, direction: 'CREDIT' });
    expect(res.body.data.counterparty.name).toBe('FinFlow Simulated Bank');
  });

  it('caps self-service simulated deposits', async () => {
    const res = await ctx.http.post('/api/v1/wallet/deposit-simulation').set(bearer(alice.accessToken)).set('Idempotency-Key', key()).send({ amount: 1_000_001, currency: 'INR' }).expect(400);
    expect(res.body.error.code).toBe('INVALID_AMOUNT');
  });

  it('withdraws within balance and rejects overdrafts', async () => {
    const ok = await ctx.http.post('/api/v1/wallet/withdrawal-simulation').set(bearer(alice.accessToken)).set('Idempotency-Key', key()).send({ amount: 40_000, currency: 'INR' }).expect(201);
    expect(ok.body.data).toMatchObject({ type: 'WITHDRAWAL_SIMULATION', direction: 'DEBIT' });
    expect(await balanceOf(alice.walletId)).toBe(60_000);
    const over = await ctx.http.post('/api/v1/wallet/withdrawal-simulation').set(bearer(alice.accessToken)).set('Idempotency-Key', key()).send({ amount: 60_001, currency: 'INR' }).expect(422);
    expect(over.body.error.code).toBe('INSUFFICIENT_BALANCE');
  });
});

describe('refund simulation', () => {
  const refund = (user: TestUser, id: string, k = key()) =>
    ctx.http.post(`/api/v1/transfers/${id}/refund-simulation`).set(bearer(user.accessToken)).set('Idempotency-Key', k).send({ reason: 'Returned item' });

  it('lets the recipient refund once, with compensating entries and the original preserved', async () => {
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 30_000 }).expect(201);
    const originalId = body.data.id;
    const originalEntries = await LedgerEntryModel.find({ transactionId: originalId }).lean();

    const res = await refund(bob, originalId).expect(201);
    expect(res.body.data).toMatchObject({ type: 'REFUND_SIMULATION', status: 'COMPLETED', amount: 30_000, relatedTransactionId: originalId, direction: 'DEBIT' });
    expect(await balanceOf(alice.walletId)).toBe(100_000);
    expect(await balanceOf(bob.walletId)).toBe(0);

    const original = await TransactionModel.findById(originalId).lean();
    expect(original).toMatchObject({ status: 'COMPLETED', amount: 30_000 });
    expect(original!.refundTransactionId!.toString()).toBe(res.body.data.id);
    expect(await LedgerEntryModel.find({ transactionId: originalId }).lean()).toEqual(originalEntries);
    expect(await LedgerEntryModel.countDocuments({ transactionId: res.body.data.id })).toBe(2);

    const again = await refund(bob, originalId).expect(409);
    expect(again.body.error.code).toBe('ALREADY_REFUNDED');
  });

  it('does not let the sender or a third party refund', async () => {
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    expect((await refund(alice, body.data.id).expect(422)).body.error.code).toBe('REFUND_NOT_ALLOWED');
    const mallory = await registerUser(ctx);
    expect((await refund(mallory, body.data.id).expect(404)).body.error.code).toBe('TRANSACTION_NOT_FOUND');
  });

  it('records a FAILED refund when the recipient has spent the money, and allows a later refund', async () => {
    const carol = await registerUser(ctx);
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 10_000 }).expect(201);
    await transfer(ctx, bob, { recipientEmail: carol.email, amount: 6_000 }).expect(201);
    const failed = await refund(bob, body.data.id).expect(422);
    expect(failed.body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect(await TransactionModel.countDocuments({ relatedTransactionId: body.data.id, status: 'FAILED' })).toBe(1);
    await deposit(ctx, bob, 6_000);
    await refund(bob, body.data.id).expect(201);
  });
});

describe('ledger immutability and database backstops', () => {
  it('rejects updates and deletes of ledger entries through the model', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    await expect(LedgerEntryModel.updateOne({}, { amount: 1 })).rejects.toMatchObject({ code: 'OPERATION_NOT_ALLOWED' });
    await expect(LedgerEntryModel.deleteMany({})).rejects.toMatchObject({ code: 'OPERATION_NOT_ALLOWED' });
    await expect(LedgerEntryModel.findOneAndUpdate({}, { amount: 1 })).rejects.toMatchObject({ code: 'OPERATION_NOT_ALLOWED' });
    const entry = await LedgerEntryModel.findOne();
    entry!.amount = 1;
    await expect(entry!.save()).rejects.toMatchObject({ code: 'OPERATION_NOT_ALLOWED' });
  });

  it('MongoDB itself rejects a negative user balance or fractional amount (collection validator)', async () => {
    await expect(WalletModel.collection.updateOne({ _id: WalletModel.castObject({ _id: alice.walletId })._id }, { $set: { balance: -1 } })).rejects.toMatchObject({ code: 121 });
    await expect(WalletModel.collection.updateOne({ _id: WalletModel.castObject({ _id: alice.walletId })._id }, { $set: { balance: 10.5 } })).rejects.toMatchObject({ code: 121 });
  });
});
