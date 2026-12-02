import http from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import supertest from 'supertest';
import type { Express } from 'express';
import { connectDatabase, disconnectDatabase } from '../../src/infrastructure/database/connection';
import { initDatabase } from '../../src/infrastructure/database/init';
import { connectRedis, disconnectRedis, getRedis } from '../../src/infrastructure/redis/client';
import { closeSocketServer, createSocketServer } from '../../src/infrastructure/socket/socket-server';
import { env } from '../../src/config/env';
import { createApp } from '../../src/app';
import { CONSUMERS } from '../../src/bootstrap/runtime';
import { verifyAccessContext } from '../../src/modules/auth';
import { MemoryEventBus, setEventBus } from '../../src/modules/events';
import { OutboxWorker } from '../../src/modules/outbox';
import { walletService } from '../../src/modules/wallets';

export interface TestContext {
  app: Express;
  http: ReturnType<typeof supertest>;
  bus: MemoryEventBus;
  outbox: OutboxWorker;
  /** Publishes every pending outbox event through the in-memory bus until none remain. */
  drainEvents: () => Promise<number>;
  /** Starts a real HTTP + Socket.IO server on an ephemeral port (for realtime tests). */
  listen: () => Promise<string>;
}

let server: http.Server | null = null;

/** Boots real infrastructure (replica set + Redis), the event pipeline and an app instance. */
export async function startTestApp(): Promise<TestContext> {
  await connectDatabase(env.MONGO_URI, env.MONGO_DB_NAME);
  await initDatabase();
  await walletService.bootstrapSystemWallets();
  await connectRedis();

  const bus = new MemoryEventBus();
  setEventBus(bus);
  await bus.start(CONSUMERS, { consume: true });
  const outbox = new OutboxWorker(bus, { pollIntervalMs: 50, batchSize: 100, maxAttempts: 3, leaseSeconds: 30 });

  const app = createApp();
  return {
    app,
    http: supertest(app),
    bus,
    outbox,
    async drainEvents() {
      let total = 0;
      for (let i = 0; i < 10; i++) {
        const n = await outbox.drain();
        total += n;
        if (n === 0) break;
      }
      return total;
    },
    async listen() {
      server = http.createServer(app);
      await createSocketServer(server, verifyAccessContext);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
  };
}

/** Removes everything this test file created (its own database and Redis keys). */
export async function stopTestApp(): Promise<void> {
  await closeSocketServer();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  const redis = getRedis();
  if (redis && redis.status === 'ready') {
    const keys = await redis.keys(`${env.REDIS_KEY_PREFIX}*`);
    if (keys.length) await redis.del(...keys);
  }
  await disconnectRedis();
  setEventBus(null);
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await disconnectDatabase();
}
