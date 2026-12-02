import { SessionModel } from '../../src/modules/auth/session.model';
import { UserModel } from '../../src/modules/users/user.model';
import { WalletModel } from '../../src/modules/wallets/wallet.model';
import { OutboxEventModel } from '../../src/modules/outbox/outbox.model';
import { AuditLogModel } from '../../src/modules/audit/audit.model';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, cookieHeader, cookiesFrom, DEFAULT_PASSWORD, login, refresh, registerUser, uniqueEmail } from '../helpers/factories';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startTestApp();
});
afterAll(stopTestApp);

describe('registration', () => {
  it('creates user + wallet + events + audit atomically and logs the user in', async () => {
    const email = uniqueEmail('reg');
    const res = await ctx.http
      .post('/api/v1/auth/register')
      .send({ fullName: 'Asha Rao', email, password: DEFAULT_PASSWORD, confirmPassword: DEFAULT_PASSWORD })
      .expect(201);

    const { user, wallet, accessToken, csrfToken } = res.body.data;
    expect(user).toMatchObject({ email, fullName: 'Asha Rao', role: 'USER', status: 'ACTIVE' });
    expect(user.passwordHash).toBeUndefined();
    expect(wallet).toMatchObject({ currency: 'INR', balance: 0, status: 'ACTIVE', userId: user.id });
    expect(accessToken).toEqual(expect.any(String));

    const jar = cookiesFrom(res);
    expect(jar.ff_rt).toMatch(/^[a-f0-9]{24}\./);
    expect(jar.ff_csrf).toBe(csrfToken);
    const setCookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('ff_rt='))!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Path=\/api\/v1\/auth/);

    expect(await WalletModel.countDocuments({ userId: user.id })).toBe(1);
    const events = await OutboxEventModel.find({ 'payload.payload.userId': user.id }).lean();
    expect(events.map((e) => e.eventType).sort()).toEqual(['USER_REGISTERED', 'WALLET_CREATED']);
    expect(await AuditLogModel.countDocuments({ action: 'USER_REGISTERED', targetId: user.id })).toBe(1);

    const stored = await UserModel.findById(user.id).select('+passwordHash').lean();
    expect(stored!.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(stored!.passwordHash).not.toContain(DEFAULT_PASSWORD);
  });

  it('rejects duplicate email (case-insensitive)', async () => {
    const u = await registerUser(ctx);
    const res = await ctx.http
      .post('/api/v1/auth/register')
      .send({ fullName: 'Dup', email: u.email.toUpperCase(), password: DEFAULT_PASSWORD, confirmPassword: DEFAULT_PASSWORD })
      .expect(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('handles concurrent duplicate registrations: exactly one account and one wallet', async () => {
    const email = uniqueEmail('race');
    const body = { fullName: 'Race Condition', email, password: DEFAULT_PASSWORD, confirmPassword: DEFAULT_PASSWORD };
    const results = await Promise.all(Array.from({ length: 5 }, () => ctx.http.post('/api/v1/auth/register').send(body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    const user = await UserModel.findOne({ email }).lean();
    expect(await WalletModel.countDocuments({ userId: user!._id })).toBe(1);
  });

  it.each([
    [{ password: 'short' }, 'password'],
    [{ password: 'alllowercase1!' }, 'password'],
    [{ email: 'not-an-email' }, 'email'],
    [{ confirmPassword: 'Mismatch#123' }, 'confirmPassword'],
    [{ fullName: 'x' }, 'fullName'],
    [{ currency: 'EUR' }, 'currency'],
  ])('validates input %#', async (override, field) => {
    const body = { fullName: 'Valid Name', email: uniqueEmail(), password: DEFAULT_PASSWORD, confirmPassword: DEFAULT_PASSWORD, ...override };
    const res = await ctx.http.post('/api/v1/auth/register').send(body);
    expect(res.status).toBe(400);
    const paths = (res.body.error.details ?? []).map((d: { path: string }) => d.path);
    expect(paths.join(',') + res.body.error.code).toMatch(new RegExp(field === 'currency' ? 'INVALID_CURRENCY|currency' : field));
  });

  it('supports a USD wallet', async () => {
    const u = await registerUser(ctx, { currency: 'USD' });
    const me = await ctx.http.get('/api/v1/auth/me').set(bearer(u.accessToken)).expect(200);
    expect(me.body.data.wallet.currency).toBe('USD');
  });
});

describe('login', () => {
  it('logs in with correct credentials and returns a usable access token', async () => {
    const u = await registerUser(ctx);
    const { res, accessToken } = await login(ctx, u.email);
    expect(res.status).toBe(200);
    const me = await ctx.http.get('/api/v1/auth/me').set(bearer(accessToken!)).expect(200);
    expect(me.body.data.user.email).toBe(u.email);
    expect(me.body.data.wallet.id).toBe(u.walletId);
  });

  it('returns the same generic error for unknown email and wrong password', async () => {
    const u = await registerUser(ctx);
    const wrong = await ctx.http.post('/api/v1/auth/login').send({ email: u.email, password: 'Wrong#Passw0rd' }).expect(401);
    const unknown = await ctx.http.post('/api/v1/auth/login').send({ email: uniqueEmail('nobody'), password: 'Wrong#Passw0rd' }).expect(401);
    expect(wrong.body.error).toEqual(unknown.body.error);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(await AuditLogModel.countDocuments({ action: 'LOGIN_FAILED', targetId: u.id })).toBe(1);
  });

  it('locks the account after repeated failures and raises a security alert', async () => {
    const u = await registerUser(ctx);
    for (let i = 0; i < 5; i++) {
      await ctx.http.post('/api/v1/auth/login').send({ email: u.email, password: 'Wrong#Passw0rd' }).expect(401);
    }
    const locked = await ctx.http.post('/api/v1/auth/login').send({ email: u.email, password: DEFAULT_PASSWORD });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    expect(await OutboxEventModel.countDocuments({ eventType: 'SECURITY_ALERT', 'payload.payload.userId': u.id, 'payload.payload.alert': 'ACCOUNT_LOCKED' })).toBe(1);
  });

  it('blocks suspended users even with the right password', async () => {
    const u = await registerUser(ctx);
    await UserModel.updateOne({ _id: u.id }, { status: 'SUSPENDED' });
    const res = await ctx.http.post('/api/v1/auth/login').send({ email: u.email, password: DEFAULT_PASSWORD }).expect(403);
    expect(res.body.error.code).toBe('USER_SUSPENDED');
  });
});

describe('refresh token rotation', () => {
  it('rotates the refresh token and issues a new access token', async () => {
    const u = await registerUser(ctx);
    const res = await refresh(ctx, u.jar).expect(200);
    const newJar = cookiesFrom(res, { ...u.jar });
    expect(newJar.ff_rt).not.toBe(u.jar.ff_rt);
    expect(newJar.ff_rt!.split('.')[0]).toBe(u.jar.ff_rt!.split('.')[0]); // same session
    await ctx.http.get('/api/v1/auth/me').set(bearer(res.body.data.accessToken)).expect(200);
  });

  it('requires the CSRF header (double submit)', async () => {
    const u = await registerUser(ctx);
    const noHeader = await ctx.http.post('/api/v1/auth/refresh').set('Cookie', cookieHeader(u.jar)).expect(403);
    expect(noHeader.body.error.code).toBe('CSRF_TOKEN_INVALID');
    const wrongHeader = await ctx.http.post('/api/v1/auth/refresh').set('Cookie', cookieHeader(u.jar)).set('X-CSRF-Token', 'forged').expect(403);
    expect(wrongHeader.body.error.code).toBe('CSRF_TOKEN_INVALID');
  });

  it('treats a concurrent refresh within the grace window as a benign race (no revocation)', async () => {
    const u = await registerUser(ctx);
    await refresh(ctx, u.jar).expect(200);
    const race = await refresh(ctx, u.jar); // same (now previous) token, immediately
    expect(race.status).toBe(409);
    expect(race.body.error.code).toBe('REFRESH_TOKEN_RACE');
    const sid = u.jar.ff_rt!.split('.')[0];
    expect((await SessionModel.findById(sid).lean())!.revokedAt).toBeNull();
  });

  it('detects reuse of an old refresh token outside the grace window and revokes the session', async () => {
    const u = await registerUser(ctx);
    const first = await refresh(ctx, u.jar).expect(200);
    const sid = u.jar.ff_rt!.split('.')[0];
    await SessionModel.updateOne({ _id: sid }, { rotatedAt: new Date(Date.now() - 60_000) }); // simulate time passing
    const reuse = await refresh(ctx, u.jar).expect(401);
    expect(reuse.body.error.code).toBe('REFRESH_TOKEN_REUSED');
    const session = await SessionModel.findById(sid).lean();
    expect(session!.revokedReason).toBe('TOKEN_REUSE');
    // the legitimately-rotated token is dead too (whole family revoked)
    const legit = cookiesFrom(first, { ...u.jar });
    expect((await refresh(ctx, legit)).body.error.code).toBe('SESSION_REVOKED');
    // and so are access tokens bound to that session
    await ctx.http.get('/api/v1/auth/me').set(bearer(first.body.data.accessToken)).expect(401);
  });

  it('rejects a malformed or missing refresh token', async () => {
    const res = await ctx.http.post('/api/v1/auth/refresh').set('Cookie', 'ff_csrf=abc; ff_rt=garbage').set('X-CSRF-Token', 'abc').expect(401);
    expect(res.body.error.code).toBe('REFRESH_TOKEN_INVALID');
  });
});

describe('logout and sessions', () => {
  it('logout revokes the session and clears cookies; access token stops working', async () => {
    const u = await registerUser(ctx);
    const res = await ctx.http.post('/api/v1/auth/logout').set('Cookie', cookieHeader(u.jar)).set('X-CSRF-Token', u.jar.ff_csrf!).expect(200);
    expect(cookiesFrom(res, { ...u.jar }).ff_rt).toBeUndefined();
    await ctx.http.get('/api/v1/auth/me').set(bearer(u.accessToken)).expect(401);
    const again = await refresh(ctx, u.jar);
    expect(again.body.error.code).toBe('SESSION_REVOKED');
  });

  it('logout-all revokes every device and invalidates all access tokens immediately', async () => {
    const u = await registerUser(ctx);
    const second = await login(ctx, u.email);
    await ctx.http.post('/api/v1/auth/logout-all').set(bearer(u.accessToken)).expect(200);
    await ctx.http.get('/api/v1/auth/me').set(bearer(u.accessToken)).expect(401);
    await ctx.http.get('/api/v1/auth/me').set(bearer(second.accessToken!)).expect(401);
    expect(await SessionModel.countDocuments({ userId: u.id, revokedAt: null })).toBe(0);
  });

  it('lists sessions and lets a user revoke only their own', async () => {
    const u = await registerUser(ctx);
    const other = await registerUser(ctx);
    const second = await login(ctx, u.email);
    const list = await ctx.http.get('/api/v1/auth/sessions').set(bearer(u.accessToken)).expect(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    const target = list.body.data.find((s: { current: boolean }) => !s.current).id;

    // another user cannot revoke it
    await ctx.http.delete(`/api/v1/auth/sessions/${target}`).set(bearer(other.accessToken)).expect(404);
    await ctx.http.delete(`/api/v1/auth/sessions/${target}`).set(bearer(u.accessToken)).expect(200);
    await ctx.http.get('/api/v1/auth/me').set(bearer(second.accessToken!)).expect(401);
    await ctx.http.get('/api/v1/auth/me').set(bearer(u.accessToken)).expect(200);
  });
});

describe('password change', () => {
  it('requires the current password, revokes other sessions and returns a new token', async () => {
    const u = await registerUser(ctx);
    const other = await login(ctx, u.email);
    const newPassword = 'N3w#Passw0rd!';
    await ctx.http
      .patch('/api/v1/users/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: 'Wrong#Passw0rd1', newPassword, confirmPassword: newPassword })
      .expect(401);
    const res = await ctx.http
      .patch('/api/v1/users/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: DEFAULT_PASSWORD, newPassword, confirmPassword: newPassword })
      .expect(200);
    // old access tokens (tokenVersion bumped) are dead, the returned one works
    await ctx.http.get('/api/v1/auth/me').set(bearer(u.accessToken)).expect(401);
    await ctx.http.get('/api/v1/auth/me').set(bearer(other.accessToken!)).expect(401);
    await ctx.http.get('/api/v1/auth/me').set(bearer(res.body.data.accessToken)).expect(200);
    expect((await login(ctx, u.email, newPassword)).res.status).toBe(200);
    expect((await login(ctx, u.email, DEFAULT_PASSWORD)).res.status).toBe(401);
    expect(await OutboxEventModel.countDocuments({ eventType: 'SECURITY_ALERT', 'payload.payload.alert': 'PASSWORD_CHANGED', 'payload.payload.userId': u.id })).toBe(1);
  });

  it('rejects reusing the current password', async () => {
    const u = await registerUser(ctx);
    const res = await ctx.http
      .patch('/api/v1/users/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: DEFAULT_PASSWORD, newPassword: DEFAULT_PASSWORD, confirmPassword: DEFAULT_PASSWORD })
      .expect(400);
    expect(res.body.error.code).toBe('PASSWORD_REUSE');
  });
});

describe('users', () => {
  it('reads and updates the profile (cache invalidated on update)', async () => {
    const u = await registerUser(ctx, { fullName: 'Before Name' });
    expect((await ctx.http.get('/api/v1/users/profile').set(bearer(u.accessToken)).expect(200)).body.data.fullName).toBe('Before Name');
    await ctx.http.patch('/api/v1/users/profile').set(bearer(u.accessToken)).send({ fullName: 'After Name' }).expect(200);
    expect((await ctx.http.get('/api/v1/users/profile').set(bearer(u.accessToken)).expect(200)).body.data.fullName).toBe('After Name');
  });

  it('ignores attempts to escalate role or change status via profile update', async () => {
    const u = await registerUser(ctx);
    await ctx.http.patch('/api/v1/users/profile').set(bearer(u.accessToken)).send({ fullName: 'Sneaky Person', role: 'ADMIN', status: 'ACTIVE' }).expect(200);
    expect((await UserModel.findById(u.id).lean())!.role).toBe('USER');
  });

  it('looks up recipients with a masked email and refuses self and inactive users', async () => {
    const sender = await registerUser(ctx);
    const recipient = await registerUser(ctx, { fullName: 'Ravi Kumar' });
    const res = await ctx.http.get('/api/v1/users/recipients/lookup').query({ email: recipient.email }).set(bearer(sender.accessToken)).expect(200);
    expect(res.body.data).toMatchObject({ walletId: recipient.walletId, fullName: 'Ravi Kumar', currency: 'INR' });
    expect(res.body.data.emailMasked).toContain('***');
    expect(res.body.data.userId).toBeUndefined();

    const self = await ctx.http.get('/api/v1/users/recipients/lookup').query({ email: sender.email }).set(bearer(sender.accessToken));
    expect(self.body.error.code).toBe('SELF_TRANSFER_NOT_ALLOWED');
    const none = await ctx.http.get('/api/v1/users/recipients/lookup').query({ email: uniqueEmail('ghost') }).set(bearer(sender.accessToken)).expect(404);
    expect(none.body.error.code).toBe('RECIPIENT_NOT_FOUND');
  });
});
