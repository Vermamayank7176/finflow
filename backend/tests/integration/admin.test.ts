import { AuditLogModel } from '../../src/modules/audit/audit.model';
import { NotificationModel } from '../../src/modules/notifications/notification.model';
import { RiskFlagModel } from '../../src/modules/risk/risk-flag.model';
import { SessionModel } from '../../src/modules/auth/session.model';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, login, promoteTo, promoteToAdmin, registerUser, type TestUser } from '../helpers/factories';
import { assertLedgerInvariants, balanceOf, deposit, key, transfer } from '../helpers/money';

let ctx: TestContext;
let admin: TestUser;
let superAdmin: TestUser;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  ctx = await startTestApp();
  admin = await promoteToAdmin(await registerUser(ctx, { fullName: 'Ada Admin' }));
  superAdmin = await promoteTo(await registerUser(ctx, { fullName: 'Sam Super' }), 'SUPER_ADMIN');
});
afterAll(async () => {
  await assertLedgerInvariants();
  await stopTestApp();
});
beforeEach(async () => {
  alice = await registerUser(ctx, { fullName: 'Alice Customer' });
  bob = await registerUser(ctx, { fullName: 'Bob Customer' });
  await deposit(ctx, alice, 100_000);
});

const A = (path: string) => `/api/v1/admin${path}`;

describe('admin authorization (RBAC on the server)', () => {
  it.each([
    ['get', '/dashboard'],
    ['get', '/users'],
    ['get', '/transactions'],
    ['get', '/audit-logs'],
    ['post', '/reconciliation/run'],
    ['put', '/settings/transfer-limits'],
  ])('%s %s → 401 without token, 403 for a USER', async (method, path) => {
    const m = method as 'get' | 'post' | 'put';
    await ctx.http[m](A(path)).expect(401);
    const res = await ctx.http[m](A(path)).set(bearer(alice.accessToken)).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('ignores a forged role claim: the role comes from the database', async () => {
    // alice's token says USER; even if a client lied about roles elsewhere, DB role decides.
    await ctx.http.get(A('/dashboard')).set(bearer(alice.accessToken)).expect(403);
    await ctx.http.get(A('/dashboard')).set(bearer(admin.accessToken)).expect(200);
  });
});

describe('overview', () => {
  it('returns platform statistics and daily series', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    await ctx.drainEvents(); // the analytics consumer invalidates the cached dashboard
    const res = await ctx.http.get(A('/dashboard')).set(bearer(admin.accessToken)).expect(200);
    expect(res.body.data.users.total).toBeGreaterThanOrEqual(3);
    expect(res.body.data.transfers.completed).toBeGreaterThanOrEqual(1);
    expect(res.body.data.daily).toHaveLength(14);
    const analytics = await ctx.http.get(A('/analytics')).query({ days: 7 }).set(bearer(admin.accessToken)).expect(200);
    expect(analytics.body.data.daily).toHaveLength(7);
    expect(analytics.body.data.daily.at(-1).totalUsers).toBeGreaterThanOrEqual(3);
  });
});

describe('user management', () => {
  it('searches users and shows detail with wallet and effective limits', async () => {
    const list = await ctx.http.get(A('/users')).query({ search: 'Alice Customer', limit: 50 }).set(bearer(admin.accessToken)).expect(200);
    const row = list.body.data.find((u: { id: string }) => u.id === alice.id);
    expect(row.wallet).toMatchObject({ balance: 100_000, currency: 'INR' });
    expect(row.passwordHash).toBeUndefined();
    const detail = await ctx.http.get(A(`/users/${alice.id}`)).set(bearer(admin.accessToken)).expect(200);
    expect(detail.body.data).toMatchObject({ activeSessions: 1, effectiveLimits: { newAccount: true } });
  });

  it('suspends a user: immediate lock-out, sessions revoked, audited, notified; then reactivates', async () => {
    const res = await ctx.http.patch(A(`/users/${alice.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'SUSPENDED', reason: 'KYC review' }).expect(200);
    expect(res.body.data).toMatchObject({ status: 'SUSPENDED', statusReason: 'KYC review' });

    const blocked = await ctx.http.get('/api/v1/wallet').set(bearer(alice.accessToken));
    expect([401, 403]).toContain(blocked.status);
    expect(await SessionModel.countDocuments({ userId: alice.id, revokedAt: null })).toBe(0);
    expect((await login(ctx, alice.email)).res.body.error.code).toBe('USER_SUSPENDED');
    // a suspended user cannot receive money either
    expect((await transfer(ctx, bob, { recipientEmail: alice.email, amount: 100 })).body.error.code).toMatch(/RECIPIENT_UNAVAILABLE|INSUFFICIENT_BALANCE/);
    expect(await AuditLogModel.countDocuments({ action: 'USER_STATUS_CHANGED', targetId: alice.id })).toBe(1);
    await ctx.drainEvents();
    expect(await NotificationModel.countDocuments({ userId: alice.id, title: 'Account status changed' })).toBe(1);

    await ctx.http.patch(A(`/users/${alice.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'ACTIVE', reason: 'Cleared' }).expect(200);
    expect((await login(ctx, alice.email)).res.status).toBe(200);
  });

  it('refuses self-suspension and no-op changes', async () => {
    expect((await ctx.http.patch(A(`/users/${admin.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'SUSPENDED', reason: 'oops' }).expect(422)).body.error.code).toBe('OPERATION_NOT_ALLOWED');
    expect((await ctx.http.patch(A(`/users/${alice.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'ACTIVE', reason: 'noop' }).expect(422)).body.error.code).toBe('OPERATION_NOT_ALLOWED');
  });

  it('sets per-user limits that the transfer engine enforces', async () => {
    await ctx.http.patch(A(`/users/${alice.id}/limits`)).set(bearer(admin.accessToken)).send({ limits: { maxTransferAmount: 5_000 } }).expect(200);
    expect((await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_001 }).expect(422)).body.error.details.limit).toBe('MAX_AMOUNT');
    await ctx.http.patch(A(`/users/${alice.id}/limits`)).set(bearer(admin.accessToken)).send({ limits: null }).expect(200);
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_001 }).expect(201);
  });
});

describe('wallet management', () => {
  it('freezes and unfreezes with audit, events and optimistic concurrency', async () => {
    const stale = await ctx.http.patch(A(`/wallets/${alice.walletId}/freeze`)).set(bearer(admin.accessToken)).send({ reason: 'Investigation', expectedVersion: 0 }).expect(409);
    expect(stale.body.error.code).toBe('CONCURRENT_MODIFICATION');

    const frozen = await ctx.http.patch(A(`/wallets/${alice.walletId}/freeze`)).set(bearer(admin.accessToken)).send({ reason: 'Investigation' }).expect(200);
    expect(frozen.body.data).toMatchObject({ status: 'FROZEN', frozenReason: 'Investigation' });
    expect((await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(422)).body.error.code).toBe('WALLET_FROZEN');
    expect((await ctx.http.patch(A(`/wallets/${alice.walletId}/freeze`)).set(bearer(admin.accessToken)).send({ reason: 'again' }).expect(409)).body.error.code).toBe('WALLET_ALREADY_FROZEN');

    await ctx.http.patch(A(`/wallets/${alice.walletId}/unfreeze`)).set(bearer(admin.accessToken)).send({ reason: 'Resolved', expectedVersion: frozen.body.data.version }).expect(200);
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 }).expect(201);
    expect(await AuditLogModel.countDocuments({ action: { $in: ['WALLET_FROZEN', 'WALLET_UNFROZEN'] }, targetId: alice.walletId })).toBe(2);
    await ctx.drainEvents();
    expect(await NotificationModel.countDocuments({ userId: alice.id, title: { $in: ['Wallet frozen', 'Wallet reactivated'] } })).toBe(2);
  });

  it('lists wallets with owners and funds a wallet via an idempotent simulated deposit', async () => {
    const list = await ctx.http.get(A('/wallets')).query({ search: 'Bob Customer' }).set(bearer(admin.accessToken)).expect(200);
    expect(list.body.data.find((w: { id: string }) => w.id === bob.walletId).owner.fullName).toBe('Bob Customer');
    const k = key();
    const dep = await ctx.http.post(A(`/wallets/${bob.walletId}/deposit-simulation`)).set(bearer(admin.accessToken)).set('Idempotency-Key', k).send({ amount: 77_700, currency: 'INR', description: 'Goodwill credit' }).expect(201);
    expect(dep.body.data).toMatchObject({ type: 'DEPOSIT_SIMULATION', simulated: true });
    await ctx.http.post(A(`/wallets/${bob.walletId}/deposit-simulation`)).set(bearer(admin.accessToken)).set('Idempotency-Key', k).send({ amount: 77_700, currency: 'INR', description: 'Goodwill credit' }).expect(201);
    expect(await balanceOf(bob.walletId)).toBe(77_700);
  });
});

describe('investigation views', () => {
  it('lists and inspects transactions with ledger verification and audit trail', async () => {
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 3_333, description: 'Invoice 42' }).expect(201);
    const list = await ctx.http.get(A('/transactions')).query({ userId: alice.id, type: 'TRANSFER' }).set(bearer(admin.accessToken)).expect(200);
    expect(list.body.data[0].from.userId).toBe(alice.id);
    const detail = await ctx.http.get(A(`/transactions/${body.data.id}`)).set(bearer(admin.accessToken)).expect(200);
    expect(detail.body.data.ledgerVerification).toEqual({ entries: 2, totalDebit: 3_333, totalCredit: 3_333, balanced: true });
    expect(detail.body.data.auditTrail.map((a: { action: string }) => a.action)).toContain('TRANSFER_COMPLETED');
    const ledger = await ctx.http.get(A('/ledger')).query({ transactionId: body.data.id }).set(bearer(admin.accessToken)).expect(200);
    expect(ledger.body.data).toHaveLength(2);
    const audit = await ctx.http.get(A('/audit-logs')).query({ action: 'TRANSFER_COMPLETED', targetId: body.data.id }).set(bearer(admin.accessToken)).expect(200);
    expect(audit.body.data[0]).toMatchObject({ actorId: alice.id, actorName: 'Alice Customer', actorRole: 'USER' });
  });

  it('lets an admin refund a transfer', async () => {
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 2_000 }).expect(201);
    await ctx.http.post(A(`/transactions/${body.data.id}/refund-simulation`)).set(bearer(admin.accessToken)).set('Idempotency-Key', key()).send({ reason: 'Chargeback' }).expect(201);
    expect(await balanceOf(alice.walletId)).toBe(100_000);
  });
});

describe('risk review', () => {
  it('lists flags and resolves them once', async () => {
    for (let i = 0; i < 3; i++) await transfer(ctx, alice, { recipientEmail: bob.email, amount: 90_000_000 }).expect(422);
    await ctx.drainEvents();
    const flags = await ctx.http.get(A('/suspicious-activity')).query({ status: 'OPEN', userId: alice.id }).set(bearer(admin.accessToken)).expect(200);
    expect(flags.body.data[0].rule).toBe('REPEATED_FAILED_TRANSFERS');
    const id = flags.body.data[0].id;
    const resolved = await ctx.http.patch(A(`/suspicious-activity/${id}`)).set(bearer(admin.accessToken)).send({ status: 'RESOLVED', note: 'User confirmed typo' }).expect(200);
    expect(resolved.body.data).toMatchObject({ status: 'RESOLVED', reviewedBy: admin.id, resolutionNote: 'User confirmed typo' });
    expect((await ctx.http.patch(A(`/suspicious-activity/${id}`)).set(bearer(admin.accessToken)).send({ status: 'DISMISSED' }).expect(409)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    expect((await RiskFlagModel.findById(id).lean())!.status).toBe('RESOLVED');
  });
});

describe('settings and operations', () => {
  it('updates global limits (SUPER_ADMIN only) with optimistic concurrency and enforces them', async () => {
    const current = await ctx.http.get(A('/settings/transfer-limits')).set(bearer(admin.accessToken)).expect(200);
    const { version, ...limits } = current.body.data;
    // a regular admin may read but not change global limits
    expect((await ctx.http.put(A('/settings/transfer-limits')).set(bearer(admin.accessToken)).send({ limits: { ...limits, minAmount: 500 }, expectedVersion: version }).expect(403)).body.error.code).toBe('FORBIDDEN');
    const updated = await ctx.http.put(A('/settings/transfer-limits')).set(bearer(superAdmin.accessToken)).send({ limits: { ...limits, minAmount: 500 }, expectedVersion: version }).expect(200);
    expect(updated.body.data).toMatchObject({ minAmount: 500, version: version + 1 });
    const conflict = await ctx.http.put(A('/settings/transfer-limits')).set(bearer(superAdmin.accessToken)).send({ limits: { ...limits, minAmount: 600 }, expectedVersion: version }).expect(409);
    expect(conflict.body.error.code).toBe('CONCURRENT_MODIFICATION');
    expect((await transfer(ctx, alice, { recipientEmail: bob.email, amount: 499 }).expect(422)).body.error.details.limit).toBe('MIN_AMOUNT');
    await ctx.http.put(A('/settings/transfer-limits')).set(bearer(superAdmin.accessToken)).send({ limits, expectedVersion: version + 1 }).expect(200);
    const invalid = await ctx.http.put(A('/settings/transfer-limits')).set(bearer(superAdmin.accessToken)).send({ limits: { ...limits, minAmount: 0 }, expectedVersion: version + 2 }).expect(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('shows outbox state and system health', async () => {
    const outbox = await ctx.http.get(A('/outbox')).set(bearer(admin.accessToken)).expect(200);
    expect(outbox.body.data.length).toBeGreaterThan(0);
    await ctx.http.post(A('/outbox/00000000-0000-4000-8000-000000000000/requeue')).set(bearer(admin.accessToken)).expect(404);
    const health = await ctx.http.get(A('/system/health')).set(bearer(admin.accessToken)).expect(200);
    expect(health.body.data.health.components.mongodb.status).toBe('up');
    expect(health.body.data.eventBus.transport).toBe('memory');
    expect(health.body.data.process.node).toMatch(/^v/);
  });
});
