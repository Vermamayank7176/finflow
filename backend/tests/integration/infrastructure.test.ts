import mongoose from 'mongoose';
import { startTestApp, stopTestApp, type TestContext } from '../helpers/test-app';
import { runInTransaction } from '../../src/infrastructure/database/transaction';
import { cache } from '../../src/infrastructure/redis/cache.service';
import { redisKey } from '../../src/infrastructure/redis/client';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await startTestApp();
});
afterAll(stopTestApp);

describe('infrastructure', () => {
  it('runs against a MongoDB replica set (transactions available)', async () => {
    const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
    expect(hello.setName).toBeTruthy();
  });

  it('exposes liveness, readiness and component health', async () => {
    const live = await ctx.http.get('/health/live').expect(200);
    expect(live.body.status).toBe('up');
    const ready = await ctx.http.get('/health/ready').expect(200);
    expect(ready.body.components.mongodb.status).toBe('up');
    const health = await ctx.http.get('/health').expect(200);
    expect(health.body.components.redis.status).toBe('up');
  });

  it('exposes Prometheus metrics', async () => {
    const res = await ctx.http.get('/metrics').expect(200);
    expect(res.text).toContain('finflow_http_requests_total');
  });

  it('serves an API index at the bare /api/v1 prefix', async () => {
    const res = await ctx.http.get('/api/v1').expect(200);
    expect(res.body).toMatchObject({ success: true, data: { name: 'FinFlow API', version: 'v1' } });
  });

  it('returns a consistent error envelope with a request id for unknown routes', async () => {
    const res = await ctx.http.get('/api/v1/does-not-exist').expect(404);
    expect(res.body).toMatchObject({ success: false, error: { code: 'ROUTE_NOT_FOUND' } });
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('rejects malformed JSON with INVALID_JSON', async () => {
    const res = await ctx.http.post('/api/v1/anything').set('Content-Type', 'application/json').send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rolls back every write when a transaction callback throws', async () => {
    const col = mongoose.connection.db!.collection('tx_probe');
    await col.insertOne({ _id: 'seed' as unknown as mongoose.Types.ObjectId });
    await expect(
      runInTransaction(
        async (session) => {
          await col.insertOne({ _id: 'a' as unknown as mongoose.Types.ObjectId }, { session });
          await col.insertOne({ _id: 'b' as unknown as mongoose.Types.ObjectId }, { session });
          throw new Error('boom');
        },
        { label: 'test.rollback' },
      ),
    ).rejects.toThrow('boom');
    expect(await col.countDocuments()).toBe(1);
  });

  it('caches values in Redis and fails open on invalidation', async () => {
    const key = redisKey('probe');
    await cache.set(key, { hello: 'world' }, 30);
    expect(await cache.get(key)).toEqual({ hello: 'world' });
    await cache.del(key);
    expect(await cache.get(key)).toBeNull();
  });
});
