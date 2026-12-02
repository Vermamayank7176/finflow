import { Types } from 'mongoose';
import { NotificationModel } from '../../src/modules/notifications/notification.model';
import { OutboxEventModel } from '../../src/modules/outbox/outbox.model';
import { ProcessedEventModel } from '../../src/modules/events/processed-event.model';
import { RiskFlagModel } from '../../src/modules/risk/risk-flag.model';
import { UserModel } from '../../src/modules/users/user.model';
import { MemoryEventBus, type EventBus, type OutboundMessage, type EventEnvelope } from '../../src/modules/events';
import { OutboxWorker, outboxService } from '../../src/modules/outbox';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { registerUser, type TestUser } from '../helpers/factories';
import { assertLedgerInvariants, balanceOf, deposit, transfer } from '../helpers/money';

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
  await ctx.drainEvents();
  alice = await registerUser(ctx, { fullName: 'Alice Events' });
  bob = await registerUser(ctx, { fullName: 'Bob Events' });
  await deposit(ctx, alice, 200_000);
  await ctx.drainEvents();
});

/** A bus that records publishes and can be told to fail. */
class StubBus implements EventBus {
  readonly name = 'memory' as const;
  published: OutboundMessage[] = [];
  failWith: string | null = null;
  async start() {}
  async stop() {}
  async health() {
    return { status: 'up' as const };
  }
  async consumerLag() {
    return {};
  }
  ready = true;
  isReady() {
    return this.ready;
  }
  async publish(messages: OutboundMessage[]) {
    if (this.failWith) throw new Error(this.failWith);
    await new Promise((r) => setTimeout(r, 5));
    this.published.push(...messages);
  }
}

describe('transactional outbox → event bus → consumers', () => {
  it('delivers TRANSFER_COMPLETED to every consumer group and creates notifications for both parties', async () => {
    const { body } = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 12_300 }).expect(201);
    const outboxEvent = await OutboxEventModel.findOne({ eventType: 'TRANSFER_COMPLETED', 'payload.payload.transactionId': body.data.id }).lean();
    expect(outboxEvent!.status).toBe('PENDING');

    await ctx.drainEvents();

    expect((await OutboxEventModel.findById(outboxEvent!._id).lean())!.status).toBe('PUBLISHED');
    const groups = (await ProcessedEventModel.find({ eventId: outboxEvent!.eventId }).lean()).map((p) => p.consumerGroup).sort();
    expect(groups).toEqual(['analytics', 'notifications', 'risk']);
    const sent = await NotificationModel.findOne({ userId: alice.id, type: 'MONEY_SENT' }).lean();
    const received = await NotificationModel.findOne({ userId: bob.id, type: 'MONEY_RECEIVED' }).lean();
    expect(sent!.message).toBe('You sent ₹123.00 to Bob Events.');
    expect(received!.message).toBe('You received ₹123.00 from Alice Events.');
    expect(received!.data).toMatchObject({ transactionId: body.data.id, amount: 12_300 });
  });

  it('is idempotent: redelivered events never create duplicate notifications', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 1_000 }).expect(201);
    await ctx.drainEvents();
    const before = await NotificationModel.countDocuments({ userId: { $in: [alice.id, bob.id] } });

    // 1) broker redelivery of the same message
    const published = ctx.bus.published.filter((m) => m.event.eventType === 'TRANSFER_COMPLETED');
    await ctx.bus.publish([published[published.length - 1]!]);
    // 2) worker crashed after publishing but before marking PUBLISHED → event re-published
    await OutboxEventModel.updateMany({ eventType: 'TRANSFER_COMPLETED' }, { status: 'PENDING', availableAt: new Date(0) });
    await ctx.drainEvents();

    expect(await NotificationModel.countDocuments({ userId: { $in: [alice.id, bob.id] } })).toBe(before);
  });

  it('keeps money movement correct while the broker is down, then catches up (backoff, attempts, lastError)', async () => {
    const stub = new StubBus();
    stub.failWith = 'broker unavailable';
    const worker = new OutboxWorker(stub, { pollIntervalMs: 50, batchSize: 50, maxAttempts: 3, leaseSeconds: 30 });

    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_000 }).expect(201);
    expect(await balanceOf(bob.walletId)).toBe(5_000); // financial result does not depend on Kafka

    await worker.runOnce();
    const failed = await OutboxEventModel.findOne({ 'payload.payload.transactionId': res.body.data.id }).lean();
    expect(failed).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'broker unavailable' });
    expect(failed!.availableAt.getTime()).toBeGreaterThan(Date.now());

    // attempts exhausted → FAILED (dead), visible to operators, then requeued by an admin
    await OutboxEventModel.updateOne({ _id: failed!._id }, { availableAt: new Date(0) });
    await worker.runOnce();
    await OutboxEventModel.updateOne({ _id: failed!._id }, { availableAt: new Date(0) });
    await worker.runOnce();
    expect((await OutboxEventModel.findById(failed!._id).lean())!.status).toBe('FAILED');
    expect((await outboxService.stats()).counts.FAILED).toBeGreaterThanOrEqual(1);

    await outboxService.requeue(failed!.eventId, alice.id);
    stub.failWith = null;
    await worker.drain();
    expect((await OutboxEventModel.findById(failed!._id).lean())!.status).toBe('PUBLISHED');
    expect(stub.published.some((m) => m.event.eventId === failed!.eventId)).toBe(true);
    await OutboxEventModel.updateMany({ status: { $ne: 'PUBLISHED' } }, { status: 'PUBLISHED' }); // leave nothing for ctx bus
  });

  it('never dead-letters events because of broker connectivity problems', async () => {
    const stub = new StubBus();
    const worker = new OutboxWorker(stub, { pollIntervalMs: 50, batchSize: 50, maxAttempts: 2, leaseSeconds: 30 });
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 600 }).expect(201);
    const filter = { 'payload.payload.transactionId': res.body.data.id };

    stub.ready = false; // producer known to be disconnected → nothing is claimed
    expect(await worker.runOnce()).toBe(0);
    expect(await OutboxEventModel.findOne(filter).lean()).toMatchObject({ status: 'PENDING', attempts: 0 });

    stub.ready = true;
    stub.failWith = 'KafkaJSConnectionError: Connection refused';
    for (let i = 0; i < 5; i++) {
      await worker.runOnce();
      await OutboxEventModel.updateMany({ status: 'PENDING' }, { availableAt: new Date(0) });
    }
    expect(await OutboxEventModel.findOne(filter).lean()).toMatchObject({ status: 'PENDING', attempts: 0 });

    stub.failWith = null;
    await worker.drain();
    expect((await OutboxEventModel.findOne(filter).lean())!.status).toBe('PUBLISHED');
    await OutboxEventModel.updateMany({ status: { $ne: 'PUBLISHED' } }, { status: 'PUBLISHED' });
  });

  it('two concurrent workers never publish the same event twice', async () => {
    for (let i = 0; i < 15; i++) await transfer(ctx, alice, { recipientEmail: bob.email, amount: 100 + i }).expect(201);
    const pending = await OutboxEventModel.countDocuments({ status: 'PENDING' });
    const stub = new StubBus();
    const w1 = new OutboxWorker(stub, { pollIntervalMs: 50, batchSize: 4, maxAttempts: 3, leaseSeconds: 30 });
    const w2 = new OutboxWorker(stub, { pollIntervalMs: 50, batchSize: 4, maxAttempts: 3, leaseSeconds: 30 });
    await Promise.all([w1.drain(), w2.drain(), w1.drain(), w2.drain()]);
    const ids = stub.published.map((m) => m.event.eventId);
    expect(ids.length).toBe(pending);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('recovers events claimed by a crashed worker once the lease expires', async () => {
    await transfer(ctx, alice, { recipientEmail: bob.email, amount: 700 }).expect(201);
    await OutboxEventModel.updateMany({ status: 'PENDING' }, { status: 'PROCESSING', lockToken: 'dead-worker', lockedUntil: new Date(Date.now() - 1000) });
    await ctx.drainEvents();
    expect(await OutboxEventModel.countDocuments({ status: { $ne: 'PUBLISHED' } })).toBe(0);
  });
});

describe('consumer retries and dead-lettering', () => {
  it('retries a failing handler, rolls back its writes, then dead-letters the event', async () => {
    const bus = new MemoryEventBus();
    let calls = 0;
    await bus.start(
      [
        {
          group: 'always-fails',
          eventTypes: ['TRANSFER_COMPLETED'],
          async handle() {
            calls++;
            throw new Error('downstream exploded');
          },
        },
      ],
      { consume: true },
    );
    const event = ctx.bus.published.find((m) => m.event.eventType === 'DEPOSIT_COMPLETED')!;
    const fake = { ...event, event: { ...event.event, eventType: 'TRANSFER_COMPLETED', eventId: `dlq-${Date.now()}` } as EventEnvelope };
    await bus.publish([fake]);
    expect(calls).toBe(3);
    expect(bus.deadLetters).toHaveLength(1);
    expect(bus.deadLetters[0]).toMatchObject({ group: 'always-fails', error: 'downstream exploded', attempts: 3 });
    expect(await ProcessedEventModel.countDocuments({ consumerGroup: 'always-fails' })).toBe(0);
  });
});

describe('asynchronous risk engine', () => {
  it('flags a large transfer and emits SUSPICIOUS_ACTIVITY_DETECTED', async () => {
    // createdAt is immutable through Mongoose; age the account via the raw collection.
    await UserModel.collection.updateOne({ _id: new Types.ObjectId(alice.id) }, { $set: { createdAt: new Date(Date.now() - 30 * 86_400_000) } });
    await deposit(ctx, alice, 1_000_000);
    await deposit(ctx, alice, 1_000_000);
    await deposit(ctx, alice, 1_000_000);
    await deposit(ctx, alice, 1_000_000);
    await deposit(ctx, alice, 1_000_000);
    const res = await transfer(ctx, alice, { recipientEmail: bob.email, amount: 5_000_000 }).expect(201);
    await ctx.drainEvents();
    const flag = await RiskFlagModel.findOne({ transactionId: res.body.data.id, rule: 'LARGE_TRANSFER' }).lean();
    expect(flag).toMatchObject({ severity: 'MEDIUM', status: 'OPEN' });
    expect(await OutboxEventModel.countDocuments({ eventType: 'SUSPICIOUS_ACTIVITY_DETECTED', 'payload.payload.flagId': flag!._id.toString() })).toBe(1);
  });

  it('flags repeated failed transfers once per window (de-duplicated)', async () => {
    for (let i = 0; i < 5; i++) await transfer(ctx, alice, { recipientEmail: bob.email, amount: 50_000_000 }).expect(422);
    await ctx.drainEvents();
    const flags = await RiskFlagModel.find({ userId: alice.id, rule: 'REPEATED_FAILED_TRANSFERS' }).lean();
    expect(flags).toHaveLength(1);
    expect(await NotificationModel.countDocuments({ userId: alice.id, type: 'TRANSFER_FAILED' })).toBe(5);
  });
});
