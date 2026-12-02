import { Types } from 'mongoose';
import { AuditLogModel } from '../../src/modules/audit/audit.model';
import { LedgerEntryModel } from '../../src/modules/ledger/ledger.model';
import { TransactionModel } from '../../src/modules/transactions/transaction.model';
import { WalletModel } from '../../src/modules/wallets/wallet.model';
import { IdempotencyRecordModel } from '../../src/modules/idempotency/idempotency.model';
import { JobLockModel } from '../../src/infrastructure/jobs/job-lock.model';
import { JobScheduler } from '../../src/infrastructure/jobs/scheduler';
import { recoveryService } from '../../src/modules/transfers';
import { dailySummaryService } from '../../src/modules/analytics';
import { DailySummaryModel } from '../../src/modules/analytics/daily-summary.model';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, promoteTo, promoteToAdmin, registerUser, type TestUser } from '../helpers/factories';
import { assertLedgerInvariants, deposit, transfer } from '../helpers/money';

let ctx: TestContext;
let admin: TestUser;
let superAdmin: TestUser;
let alice: TestUser;
let bob: TestUser;
const oid = (id: string) => new Types.ObjectId(id);
const A = (path: string) => `/api/v1/admin${path}`;
const runFull = async () => (await ctx.http.post(A('/reconciliation/run')).set(bearer(admin.accessToken)).expect(201)).body.data;
const types = (report: { discrepancies: { type: string }[] }) => [...new Set(report.discrepancies.map((d) => d.type))].sort();

beforeAll(async () => {
  ctx = await startTestApp();
  admin = await promoteToAdmin(await registerUser(ctx, { fullName: 'Recon Admin' }));
  superAdmin = await promoteTo(await registerUser(ctx, { fullName: 'Recon Super' }), 'SUPER_ADMIN');
  alice = await registerUser(ctx, { fullName: 'Alice Recon' });
  bob = await registerUser(ctx, { fullName: 'Bob Recon' });
  await deposit(ctx, alice, 500_000);
  for (let i = 0; i < 5; i++) await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 * (i + 1) }).expect(201);
  const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 9_000 }).expect(201);
  await ctx.http.post(`/api/v1/transfers/${body.data.id}/refund-simulation`).set(bearer(bob.accessToken)).set('Idempotency-Key', `refund-${Date.now()}`).send({}).expect(201);
});
afterAll(async () => {
  await assertLedgerInvariants();
  await stopTestApp();
});

describe('reconciliation engine', () => {
  it('reports a clean system with exact totals and stores the report', async () => {
    const report = await runFull();
    expect(report).toMatchObject({ scope: 'FULL', status: 'COMPLETED', healthy: true, discrepancies: [] });
    expect(report.summary).toMatchObject({ discrepancyCount: 0, netByCurrency: { INR: 0, USD: 0 } });
    expect(report.summary.totalDebits).toBe(report.summary.totalCredits);
    expect(report.summary.walletsChecked).toBeGreaterThanOrEqual(5);
    const list = await ctx.http.get(A('/reconciliation')).set(bearer(admin.accessToken)).expect(200);
    expect(list.body.data[0].id).toBe(report.id);
    const one = await ctx.http.get(A(`/reconciliation/reports/${report.id}`)).set(bearer(admin.accessToken)).expect(200);
    expect(one.body.data.summary.discrepancyCount).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'RECONCILIATION_RUN' })).toBeGreaterThanOrEqual(1);
  });

  it('stays clean while transfers commit concurrently (snapshot reads)', async () => {
    await deposit(ctx, bob, 100_000);
    const [report] = await Promise.all([
      runFull(),
      ...Array.from({ length: 10 }, (_, i) =>
        i % 2 ? transfer(ctx, alice, { recipientEmail: bob.email, amount: 300 }) : transfer(ctx, bob, { recipientEmail: alice.email, amount: 200 }),
      ),
    ]);
    expect(report.summary.discrepancyCount).toBe(0);
  });

  it('detects a tampered balance snapshot; the audited resync corrects it from the ledger', async () => {
    const before = (await WalletModel.findById(bob.walletId).lean())!.balance;
    await WalletModel.collection.updateOne({ _id: oid(bob.walletId) }, { $inc: { balance: 1_234 } }); // bypasses the app

    const full = await runFull();
    expect(types(full)).toEqual(['BALANCE_MISMATCH', 'GLOBAL_IMBALANCE', 'LAST_BALANCE_AFTER_MISMATCH']);
    const mismatch = full.discrepancies.find((d: { type: string }) => d.type === 'BALANCE_MISMATCH');
    expect(mismatch).toMatchObject({ walletId: bob.walletId, expected: before, actual: before + 1_234 });

    const walletReport = await ctx.http.get(A(`/reconciliation/${bob.walletId}`)).set(bearer(admin.accessToken)).expect(200);
    expect(walletReport.body.data.scope).toBe('WALLET');
    expect(walletReport.body.data.healthy).toBe(false);

    // investigation is an admin task; the financial correction needs a SUPER_ADMIN
    await ctx.http.post(A(`/reconciliation/${bob.walletId}/resync-snapshot`)).set(bearer(admin.accessToken)).send({ reason: 'not allowed' }).expect(403);
    const fix = await ctx.http.post(A(`/reconciliation/${bob.walletId}/resync-snapshot`)).set(bearer(superAdmin.accessToken)).send({ reason: 'Incident #42: snapshot drift' }).expect(200);
    expect(fix.body.data).toMatchObject({ before: before + 1_234, after: before });
    expect(await AuditLogModel.countDocuments({ action: 'WALLET_SNAPSHOT_RESYNCED', targetId: bob.walletId })).toBe(1);
    expect((await runFull()).summary.discrepancyCount).toBe(0);
    const again = await ctx.http.post(A(`/reconciliation/${bob.walletId}/resync-snapshot`)).set(bearer(superAdmin.accessToken)).send({ reason: 'noop' }).expect(422);
    expect(again.body.error.code).toBe('OPERATION_NOT_ALLOWED');
  });

  it('detects inconsistent transaction states and orphan / unbalanced postings without modifying them', async () => {
    const tx = await TransactionModel.findOne({ type: 'TRANSFER', status: 'COMPLETED', refundTransactionId: null }).lean();
    await TransactionModel.collection.updateOne({ _id: tx!._id }, { $set: { status: 'FAILED' } });
    const orphanTxId = new Types.ObjectId();
    await LedgerEntryModel.collection.insertOne({
      transactionId: orphanTxId, transactionReference: 'FF-FAKE', transactionType: 'TRANSFER', walletId: oid(alice.walletId),
      direction: 'CREDIT', amount: 1, currency: 'INR', balanceAfter: 1, sequence: 9_999, description: 'tampered', createdAt: new Date(),
    });

    const report = await runFull();
    expect(types(report)).toEqual(
      expect.arrayContaining(['INCONSISTENT_TRANSACTION_STATE', 'ORPHAN_LEDGER_ENTRY', 'BALANCE_MISMATCH', 'SEQUENCE_MISMATCH', 'GLOBAL_IMBALANCE']),
    );
    // reconciliation reported, but did NOT silently fix anything
    expect((await TransactionModel.findById(tx!._id).lean())!.status).toBe('FAILED');
    expect(await LedgerEntryModel.countDocuments({ transactionId: orphanTxId })).toBe(1);
    // and the controlled correction refuses when the ledger itself is inconsistent
    const refused = await ctx.http.post(A(`/reconciliation/${alice.walletId}/resync-snapshot`)).set(bearer(superAdmin.accessToken)).send({ reason: 'try' }).expect(409);
    expect(refused.body.error.code).toBe('RECONCILIATION_REQUIRED');

    // restore (test cleanup through the raw driver, as an operator would after investigation)
    await TransactionModel.collection.updateOne({ _id: tx!._id }, { $set: { status: 'COMPLETED' } });
    await LedgerEntryModel.collection.deleteOne({ transactionId: orphanTxId });
    expect((await runFull()).summary.discrepancyCount).toBe(0);
  });
});

describe('stale transaction recovery', () => {
  it('cancels PROCESSING transactions with no postings and finalises their idempotency record', async () => {
    const wallet = await WalletModel.findById(alice.walletId).lean();
    const stale = await TransactionModel.create({
      reference: `FF-20200101-STALE${Date.now() % 1000}`, type: 'TRANSFER', status: 'PROCESSING', amount: 500, currency: 'INR',
      fromWalletId: wallet!._id, toWalletId: oid(bob.walletId), fromUserId: oid(alice.id), toUserId: oid(bob.id), fromName: 'A', toName: 'B',
      participantWalletIds: [wallet!._id, oid(bob.walletId)], initiatedByUserId: oid(alice.id), initiatedByRole: 'USER', simulated: false, idempotencyKey: 'stale-key-123',
    });
    await TransactionModel.collection.updateOne({ _id: stale._id }, { $set: { createdAt: new Date(Date.now() - 60 * 60_000) } });
    await IdempotencyRecordModel.create({
      userId: oid(alice.id), key: 'stale-key-123', operation: 'transfer.create', requestFingerprint: 'x', status: 'IN_PROGRESS',
      lockToken: 'dead', lockedUntil: new Date(Date.now() - 60_000), transactionId: stale._id, expiresAt: new Date(Date.now() + 3_600_000),
    });

    const report = await runFull();
    expect(types(report)).toEqual(['STALE_TRANSACTION']);

    expect(await recoveryService.cancelStaleTransactions(15)).toMatchObject({ cancelled: 1 });
    expect(await TransactionModel.findById(stale._id).lean()).toMatchObject({ status: 'CANCELLED', failureCode: 'TRANSACTION_CANCELLED' });
    expect(await IdempotencyRecordModel.findOne({ key: 'stale-key-123' }).lean()).toMatchObject({ status: 'FAILED', responseStatusCode: 500 });
    expect(await AuditLogModel.countDocuments({ action: 'TRANSACTION_CANCELLED_STALE', targetId: stale._id.toString() })).toBe(1);
    expect((await runFull()).summary.discrepancyCount).toBe(0);
  });
});

describe('job scheduler (lease-locked)', () => {
  it('runs a job on exactly one of several competing instances', async () => {
    let runs = 0;
    const job = { name: `test-job-${Date.now()}`, intervalMs: 60_000, leaseMs: 5_000, run: async () => { runs++; await new Promise((r) => setTimeout(r, 50)); return { ok: true }; } };
    const instances = Array.from({ length: 5 }, () => new JobScheduler().register(job));
    const results = await Promise.all(instances.map((s) => s.tryRun(job)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(runs).toBe(1);
    // not due again until the interval passes
    expect(await instances[0]!.tryRun(job)).toBe(false);
    const lock = await JobLockModel.findById(job.name).lean();
    expect(lock).toMatchObject({ lastStatus: 'SUCCESS', runs: 1, lastResult: { ok: true } });
    expect(lock!.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    // runNow forces execution (still lease-protected)
    expect(await instances[1]!.runNow(job.name)).toBe(true);
    expect(runs).toBe(2);
  });

  it('records failures and retries sooner', async () => {
    const job = { name: `failing-${Date.now()}`, intervalMs: 3_600_000, leaseMs: 5_000, run: async () => { throw new Error('boom'); } };
    expect(await new JobScheduler().register(job).tryRun(job)).toBe(true);
    const lock = await JobLockModel.findById(job.name).lean();
    expect(lock).toMatchObject({ lastStatus: 'FAILED', lastError: 'boom' });
    expect(lock!.nextRunAt!.getTime() - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it('materialises daily summaries', async () => {
    await dailySummaryService.materialize(2);
    const today = await DailySummaryModel.findOne({ day: new Date().toISOString().slice(0, 10) }).lean();
    expect(today!.transfersCompleted).toBeGreaterThanOrEqual(6);
    expect(today!.refunds).toBe(1);
  });
});
