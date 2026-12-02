import { AuditLogModel } from '../../src/modules/audit/audit.model';
import { NotificationModel } from '../../src/modules/notifications/notification.model';
import { UserModel } from '../../src/modules/users/user.model';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, promoteTo, registerUser, type TestUser } from '../helpers/factories';

/**
 * Role hierarchy: USER < ADMIN < SUPER_ADMIN.
 * Admins run day-to-day operations; only a super admin manages administrators, changes
 * global limits and approves financial corrections (separation of duties).
 */
let ctx: TestContext;
let superAdmin: TestUser;
let admin: TestUser;
let user: TestUser;
const A = (path: string) => `/api/v1/admin${path}`;

beforeAll(async () => {
  ctx = await startTestApp();
  superAdmin = await promoteTo(await registerUser(ctx, { fullName: 'Sara Super' }), 'SUPER_ADMIN');
  admin = await promoteTo(await registerUser(ctx, { fullName: 'Arjun Admin' }), 'ADMIN');
});
afterAll(stopTestApp);
beforeEach(async () => {
  user = await registerUser(ctx, { fullName: 'Uma User' });
});

describe('super admin inherits every admin capability', () => {
  it('can use the admin console', async () => {
    await ctx.http.get(A('/dashboard')).set(bearer(superAdmin.accessToken)).expect(200);
    await ctx.http.get(A('/users')).set(bearer(superAdmin.accessToken)).expect(200);
  });
});

describe('role management (SUPER_ADMIN only)', () => {
  it('promotes a user to ADMIN with immediate effect, audited and notified; then demotes', async () => {
    await ctx.http.get(A('/dashboard')).set(bearer(user.accessToken)).expect(403);

    const promoted = await ctx.http.patch(A(`/users/${user.id}/role`)).set(bearer(superAdmin.accessToken)).send({ role: 'ADMIN', reason: 'New operations hire' }).expect(200);
    expect(promoted.body.data.role).toBe('ADMIN');
    // same access token, next request: the role is read from the database
    await ctx.http.get(A('/dashboard')).set(bearer(user.accessToken)).expect(200);

    const audit = await AuditLogModel.findOne({ action: 'USER_ROLE_CHANGED', targetId: user.id }).lean();
    expect(audit).toMatchObject({ actorRole: 'SUPER_ADMIN', metadata: { previousRole: 'USER', role: 'ADMIN', reason: 'New operations hire' } });
    await ctx.drainEvents();
    expect(await NotificationModel.countDocuments({ userId: user.id, type: 'SECURITY_ALERT', title: 'Your access level changed' })).toBe(1);

    await ctx.http.patch(A(`/users/${user.id}/role`)).set(bearer(superAdmin.accessToken)).send({ role: 'USER', reason: 'Left the team' }).expect(200);
    await ctx.http.get(A('/dashboard')).set(bearer(user.accessToken)).expect(403);
  });

  it('is forbidden for regular admins and users', async () => {
    const body = { role: 'ADMIN', reason: 'self promotion' };
    expect((await ctx.http.patch(A(`/users/${user.id}/role`)).set(bearer(admin.accessToken)).send(body).expect(403)).body.error.code).toBe('FORBIDDEN');
    await ctx.http.patch(A(`/users/${user.id}/role`)).set(bearer(user.accessToken)).send(body).expect(403);
  });

  it('never grants SUPER_ADMIN, never changes a super admin, never changes your own role', async () => {
    await ctx.http.patch(A(`/users/${user.id}/role`)).set(bearer(superAdmin.accessToken)).send({ role: 'SUPER_ADMIN', reason: 'nope' }).expect(400);
    const self = await ctx.http.patch(A(`/users/${superAdmin.id}/role`)).set(bearer(superAdmin.accessToken)).send({ role: 'USER', reason: 'oops' }).expect(422);
    expect(self.body.error.code).toBe('OPERATION_NOT_ALLOWED');
    const other = await promoteTo(await registerUser(ctx), 'SUPER_ADMIN');
    expect((await ctx.http.patch(A(`/users/${other.id}/role`)).set(bearer(superAdmin.accessToken)).send({ role: 'USER', reason: 'coup' }).expect(422)).body.error.code).toBe('OPERATION_NOT_ALLOWED');
  });
});

describe('administrator accounts are protected from regular admins', () => {
  it('only a super admin can suspend an admin; nobody can suspend a super admin via the API', async () => {
    const victim = await promoteTo(await registerUser(ctx, { fullName: 'Other Admin' }), 'ADMIN');
    expect((await ctx.http.patch(A(`/users/${victim.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'SUSPENDED', reason: 'turf war' }).expect(403)).body.error.code).toBe('FORBIDDEN');
    await ctx.http.patch(A(`/users/${victim.id}/status`)).set(bearer(superAdmin.accessToken)).send({ status: 'SUSPENDED', reason: 'Access review' }).expect(200);
    expect((await UserModel.findById(victim.id).lean())!.status).toBe('SUSPENDED');
    expect((await ctx.http.patch(A(`/users/${superAdmin.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'SUSPENDED', reason: 'x'.repeat(5) }).expect(422)).body.error.code).toBe('OPERATION_NOT_ALLOWED');
  });

  it('regular admins can still manage regular users', async () => {
    await ctx.http.patch(A(`/users/${user.id}/status`)).set(bearer(admin.accessToken)).send({ status: 'SUSPENDED', reason: 'KYC review' }).expect(200);
  });
});

describe('sensitive configuration and corrections (SUPER_ADMIN only)', () => {
  it('admins can read limits but only a super admin can change them', async () => {
    const current = (await ctx.http.get(A('/settings/transfer-limits')).set(bearer(admin.accessToken)).expect(200)).body.data;
    const { version, ...limits } = current;
    await ctx.http.put(A('/settings/transfer-limits')).set(bearer(admin.accessToken)).send({ limits, expectedVersion: version }).expect(403);
    await ctx.http.put(A('/settings/transfer-limits')).set(bearer(superAdmin.accessToken)).send({ limits, expectedVersion: version }).expect(200);
    const audit = await AuditLogModel.findOne({ action: 'TRANSFER_LIMITS_UPDATED' }).sort({ createdAt: -1 }).lean();
    expect(audit!.actorRole).toBe('SUPER_ADMIN');
  });

  it('records the real role of the acting administrator in the audit trail', async () => {
    await ctx.http.patch(A(`/wallets/${user.walletId}/freeze`)).set(bearer(superAdmin.accessToken)).send({ reason: 'Fraud check' }).expect(200);
    expect((await AuditLogModel.findOne({ action: 'WALLET_FROZEN', targetId: user.walletId }).lean())!.actorRole).toBe('SUPER_ADMIN');
    await ctx.http.patch(A(`/wallets/${user.walletId}/unfreeze`)).set(bearer(admin.accessToken)).send({ reason: 'Cleared' }).expect(200);
    expect((await AuditLogModel.findOne({ action: 'WALLET_UNFROZEN', targetId: user.walletId }).lean())!.actorRole).toBe('ADMIN');
  });
});
