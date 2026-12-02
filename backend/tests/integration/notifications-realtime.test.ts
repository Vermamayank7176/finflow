import { io as connect, type Socket } from 'socket.io-client';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { bearer, registerUser, type TestUser } from '../helpers/factories';
import { deposit, transfer } from '../helpers/money';

let ctx: TestContext;
let baseUrl: string;
let alice: TestUser;
let bob: TestUser;
const sockets: Socket[] = [];

beforeAll(async () => {
  ctx = await startTestApp();
  baseUrl = await ctx.listen();
});
afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  await stopTestApp();
});
beforeEach(async () => {
  alice = await registerUser(ctx, { fullName: 'Alice Live' });
  bob = await registerUser(ctx, { fullName: 'Bob Live' });
  await deposit(ctx, alice, 50_000);
  await ctx.drainEvents();
});

const open = (token: string) =>
  new Promise<Socket>((resolve, reject) => {
    const s = connect(baseUrl, { path: '/socket.io', auth: { token }, transports: ['websocket'], reconnection: false });
    sockets.push(s);
    s.once('connected', () => resolve(s));
    s.once('connect_error', reject);
  });

const next = <T>(s: Socket, event: string, timeoutMs = 3000) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    s.once(event, (payload: T) => {
      clearTimeout(t);
      resolve(payload);
    });
  });

describe('notification REST API', () => {
  it('lists, counts and marks notifications as read — only my own', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 2_500 }).expect(201);
    await ctx.drainEvents();

    const count = await ctx.http.get('/api/v1/notifications/unread-count').set(bearer(bob.accessToken)).expect(200);
    expect(count.body.data.unread).toBe(2); // welcome + money received
    const unread = await ctx.http.get('/api/v1/notifications').query({ status: 'unread' }).set(bearer(bob.accessToken)).expect(200);
    const received = unread.body.data.find((n: { type: string }) => n.type === 'MONEY_RECEIVED');
    expect(received).toMatchObject({ title: 'Money received', isRead: false });

    // another user cannot touch it
    await ctx.http.patch(`/api/v1/notifications/${received.id}/read`).set(bearer(alice.accessToken)).expect(404);

    const marked = await ctx.http.patch(`/api/v1/notifications/${received.id}/read`).set(bearer(bob.accessToken)).expect(200);
    expect(marked.body.data.isRead).toBe(true);
    expect((await ctx.http.get('/api/v1/notifications/unread-count').set(bearer(bob.accessToken))).body.data.unread).toBe(1);
    await ctx.http.patch('/api/v1/notifications/read-all').set(bearer(bob.accessToken)).expect(200);
    expect((await ctx.http.get('/api/v1/notifications/unread-count').set(bearer(bob.accessToken))).body.data.unread).toBe(0);

    const page = await ctx.http.get('/api/v1/notifications').query({ limit: 1 }).set(bearer(bob.accessToken)).expect(200);
    expect(page.body.meta.pagination).toMatchObject({ limit: 1, total: 2, totalPages: 2 });
  });

  it('keeps notifications for offline users until they return', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    await ctx.drainEvents(); // bob is not connected
    const res = await ctx.http.get('/api/v1/notifications').set(bearer(bob.accessToken)).expect(200);
    expect(res.body.data.some((n: { type: string }) => n.type === 'MONEY_RECEIVED')).toBe(true);
  });
});

describe('Socket.IO real-time delivery', () => {
  it('rejects connections without a valid token', async () => {
    await expect(open('not-a-token')).rejects.toThrow('UNAUTHORIZED');
  });

  it('pushes notification:new and wallet:updated to the right users only', async () => {
    const [aliceSocket, bobSocket] = await Promise.all([open(alice.accessToken), open(bob.accessToken)]);
    const carol = await registerUser(ctx);
    await ctx.drainEvents();
    const carolSocket = await open(carol.accessToken);
    let carolGotSomething = false;
    carolSocket.on('notification:new', () => (carolGotSomething = true));

    const bobNotification = next<{ type: string; message: string }>(bobSocket, 'notification:new');
    const bobWallet = next<{ eventType: string }>(bobSocket, 'wallet:updated');
    const aliceNotification = next<{ type: string }>(aliceSocket, 'notification:new');

    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 4_200 }).expect(201);
    await ctx.drainEvents();

    expect(await bobNotification).toMatchObject({ type: 'MONEY_RECEIVED', message: 'You received ₹42.00 from Alice Live.' });
    expect(await bobWallet).toMatchObject({ eventType: 'TRANSFER_COMPLETED' });
    expect((await aliceNotification).type).toBe('MONEY_SENT');
    await new Promise((r) => setTimeout(r, 100));
    expect(carolGotSomething).toBe(false);
  });

  it('disconnects sockets when the user logs out of all devices', async () => {
    const s = await open(alice.accessToken);
    const disconnected = next<string>(s, 'disconnect');
    await ctx.http.post('/api/v1/auth/logout-all').set(bearer(alice.accessToken)).expect(200);
    expect(await disconnected).toBe('io server disconnect');
    await expect(open(alice.accessToken)).rejects.toThrow('UNAUTHORIZED');
  });
});

describe('analytics dashboard', () => {
  it('shows a live balance and event-invalidated aggregates', async () => {
    const first = await ctx.http.get('/api/v1/analytics/dashboard').set(bearer(alice.accessToken)).expect(200);
    expect(first.body.data.wallet.balance).toBe(50_000);
    expect(first.body.data.stats.totals).toMatchObject({ incoming: 50_000, outgoing: 0 });
    expect(first.body.data.stats.daily).toHaveLength(30);

    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 10_000 }).expect(201);
    // balance is never cached → correct immediately, even before events are processed
    const before = await ctx.http.get('/api/v1/analytics/dashboard').set(bearer(alice.accessToken)).expect(200);
    expect(before.body.data.wallet.balance).toBe(40_000);

    await ctx.drainEvents(); // analytics consumer invalidates the cached aggregates
    const after = await ctx.http.get('/api/v1/analytics/dashboard').set(bearer(alice.accessToken)).expect(200);
    expect(after.body.data.stats.totals).toMatchObject({ outgoing: 10_000, outgoingCount: 1 });
    expect(after.body.data.stats.daily.at(-1)).toMatchObject({ incoming: 50_000, outgoing: 10_000 });
    expect(after.body.data.stats.recentTransactions[0]).toMatchObject({ amount: 10_000, direction: 'DEBIT' });
  });
});
