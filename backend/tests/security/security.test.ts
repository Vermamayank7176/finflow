import jwt from 'jsonwebtoken';
import { env } from '../../src/config/env';
import { createApp } from '../../src/app';
import supertest from 'supertest';
import { UserModel } from '../../src/modules/users/user.model';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, registerUser, uniqueEmail, DEFAULT_PASSWORD, type TestUser } from '../helpers/factories';
import { deposit, key, transfer } from '../helpers/money';

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  ctx = await startTestApp();
  alice = await registerUser(ctx, { fullName: 'Alice Secure' });
  bob = await registerUser(ctx, { fullName: 'Bob Secure' });
  await deposit(ctx, alice, 50_000);
});
afterAll(stopTestApp);

const sign = (claims: object, opts: jwt.SignOptions = {}, secret = env.JWT_ACCESS_SECRET) =>
  jwt.sign(claims, secret, { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: 300, ...opts });

describe('JWT validation', () => {
  it.each([
    ['missing token', undefined, 'UNAUTHORIZED'],
    ['garbage token', 'Bearer not.a.jwt', 'TOKEN_INVALID'],
    ['wrong scheme', 'Basic abc', 'UNAUTHORIZED'],
  ])('rejects %s', async (_l, header, code) => {
    const req = ctx.http.get('/api/v1/wallet');
    const res = await (header ? req.set('Authorization', header) : req).expect(401);
    expect(res.body.error.code).toBe(code);
  });

  it('rejects an expired token with TOKEN_EXPIRED', async () => {
    const sid = alice.jar.ff_rt!.split('.')[0];
    const expired = sign({ role: 'USER', sid, tv: 0 }, { subject: alice.id, expiresIn: -60 });
    expect((await ctx.http.get('/api/v1/wallet').set(bearer(expired)).expect(401)).body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects a token signed with another key, even claiming ADMIN', async () => {
    const forged = sign({ role: 'ADMIN', sid: alice.jar.ff_rt!.split('.')[0], tv: 0 }, { subject: alice.id }, 'attacker-controlled-secret-attacker-controlled');
    expect((await ctx.http.get('/api/v1/admin/dashboard').set(bearer(forged)).expect(401)).body.error.code).toBe('TOKEN_INVALID');
  });

  it('a validly signed token cannot escalate privileges: role comes from the database', async () => {
    const sid = alice.jar.ff_rt!.split('.')[0];
    const lyingRole = sign({ role: 'ADMIN', sid, tv: 0 }, { subject: alice.id });
    expect((await ctx.http.get('/api/v1/admin/dashboard').set(bearer(lyingRole)).expect(403)).body.error.code).toBe('FORBIDDEN');
  });

  it('rejects a token bound to a non-existent session', async () => {
    const t = sign({ role: 'USER', sid: '000000000000000000000000', tv: 0 }, { subject: alice.id });
    expect((await ctx.http.get('/api/v1/wallet').set(bearer(t)).expect(401)).body.error.code).toBe('SESSION_REVOKED');
  });
});

describe('cross-user access (ownership derived from the token, never from client IDs)', () => {
  it('cannot read another user’s transaction, status or refund it', async () => {
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    const mallory = await registerUser(ctx);
    await ctx.http.get(`/api/v1/transfers/${body.data.id}`).set(bearer(mallory.accessToken)).expect(404);
    await ctx.http.get(`/api/v1/transfers/${body.data.id}/status`).set(bearer(mallory.accessToken)).expect(404);
    await ctx.http.post(`/api/v1/transfers/${body.data.id}/refund-simulation`).set(bearer(mallory.accessToken)).set('Idempotency-Key', key()).send({}).expect(404);
  });

  it('wallet endpoints ignore any client-supplied user or wallet id', async () => {
    const res = await ctx.http.get('/api/v1/wallet').query({ userId: bob.id, walletId: bob.walletId }).set(bearer(alice.accessToken)).expect(200);
    expect(res.body.data.id).toBe(alice.walletId);
    const ledger = await ctx.http.get('/api/v1/wallet/ledger').query({ walletId: bob.walletId }).set(bearer(alice.accessToken)).expect(200);
    expect(ledger.body.data.every((e: { walletId: string }) => e.walletId === alice.walletId)).toBe(true);
  });

  it('cannot spend from someone else’s wallet by naming it', async () => {
    const res = await transfer(ctx, alice, { recipientWalletId: alice.walletId, fromWalletId: bob.walletId, amount: 100 });
    expect(res.body.error.code).toBe('SELF_TRANSFER_NOT_ALLOWED');
  });

  it('cannot read another user’s notifications', async () => {
    await ctx.drainEvents();
    const bobs = await ctx.http.get('/api/v1/notifications').set(bearer(bob.accessToken)).expect(200);
    const id = bobs.body.data[0].id;
    await ctx.http.patch(`/api/v1/notifications/${id}/read`).set(bearer(alice.accessToken)).expect(404);
  });

  it('regular users cannot reach any admin route', async () => {
    for (const path of ['/admin/users', '/admin/ledger', `/admin/users/${bob.id}`, '/admin/system/health']) {
      expect((await ctx.http.get(`/api/v1${path}`).set(bearer(alice.accessToken))).status).toBe(403);
    }
  });
});

describe('input hardening', () => {
  it('neutralises NoSQL operator injection in login', async () => {
    const res = await ctx.http.post('/api/v1/auth/login').send({ email: { $ne: null }, password: { $ne: null } }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('strips operator keys from bodies and rejects operator-shaped values', async () => {
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: { $gt: 0 } });
    expect(res.status).toBe(400);
    const res2 = await ctx.http.patch('/api/v1/users/profile').set(bearer(alice.accessToken)).send({ fullName: 'Alice Secure', $set: { role: 'ADMIN' } }).expect(200);
    expect(res2.body.data.role).toBe('USER');
    expect((await UserModel.findById(alice.id).lean())!.role).toBe('USER');
  });

  it('treats regex metacharacters in search as literals', async () => {
    await ctx.http.get('/api/v1/wallet/transactions').query({ search: '.*(a+)+$' }).set(bearer(alice.accessToken)).expect(200);
  });

  it('rejects oversized payloads and malformed ids', async () => {
    const big = await ctx.http.post('/api/v1/auth/login').set('Content-Type', 'application/json').send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(200_000) })).expect(413);
    expect(big.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    await ctx.http.get('/api/v1/transfers/not-an-id').set(bearer(alice.accessToken)).expect(400);
  });
});

describe('transport & response hygiene', () => {
  it('sends security headers and never leaks framework details', async () => {
    const res = await ctx.http.get('/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('rejects disallowed CORS origins and allows the configured one with credentials', async () => {
    const bad = await ctx.http.get('/api/v1/auth/me').set('Origin', 'https://evil.example');
    expect(bad.status).toBe(403);
    const ok = await ctx.http.options('/api/v1/auth/me').set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'GET');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
  });

  it('allows same-origin requests (e.g. Swagger UI served by the API itself)', async () => {
    const res = await ctx.http.get('/api/v1/auth/me').set('Host', 'api.test:4000').set('Origin', 'http://api.test:4000');
    expect(res.status).toBe(401); // reached auth, not blocked by CORS
  });

  it('never returns stack traces or password hashes', async () => {
    const res = await ctx.http.get('/api/v1/auth/me').set(bearer(alice.accessToken)).expect(200);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
    const err = await ctx.http.get('/api/v1/nope');
    expect(JSON.stringify(err.body)).not.toMatch(/at .*\.ts:\d+/);
  });
});

describe('rate limiting', () => {
  it('throttles login attempts per IP+email and money movement per user', async () => {
    const prev = { auth: env.RATE_LIMIT_AUTH_PER_15_MINUTES, tx: env.RATE_LIMIT_TRANSFERS_PER_MINUTE };
    env.RATE_LIMIT_AUTH_PER_15_MINUTES = 3;
    env.RATE_LIMIT_TRANSFERS_PER_MINUTE = 2;
    const limited = supertest(createApp()); // limiters read configuration when the app is built
    try {
      const email = uniqueEmail('rl');
      const statuses = [];
      for (let i = 0; i < 5; i++) statuses.push((await limited.post('/api/v1/auth/login').send({ email, password: DEFAULT_PASSWORD })).status);
      expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
      expect(statuses.slice(3)).toEqual([429, 429]);
      const blocked = await limited.post('/api/v1/auth/login').send({ email, password: DEFAULT_PASSWORD });
      expect(blocked.body.error.code).toBe('RATE_LIMITED');
      expect(blocked.headers['ratelimit-policy'] ?? blocked.headers.ratelimit).toBeDefined();

      // Fresh user: counters live in Redis and are SHARED by every app instance (distributed limits).
      const carol = await registerUser(ctx);
      const send = () => limited.post('/api/v1/transfers').set(bearer(carol.accessToken)).set('Idempotency-Key', key()).send({ recipientEmail: bob.email, amount: 100, currency: 'INR' });
      const results = [await send(), await send(), await send()];
      // Throttling applies whatever the business outcome (carol has no funds → 422).
      expect(results.map((r) => r.status)).toEqual([422, 422, 429]);
      const viaOtherInstance = await ctx.http.post('/api/v1/transfers').set(bearer(carol.accessToken)).set('Idempotency-Key', key()).send({ recipientEmail: bob.email, amount: 100, currency: 'INR' });
      expect(viaOtherInstance.status).not.toBe(429); // the other instance was built with a high limit, same shared counter
    } finally {
      env.RATE_LIMIT_AUTH_PER_15_MINUTES = prev.auth;
      env.RATE_LIMIT_TRANSFERS_PER_MINUTE = prev.tx;
    }
  });
});
