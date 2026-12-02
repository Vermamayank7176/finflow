import net from 'node:net';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * Integration tests run against a REAL MongoDB replica set (multi-document transactions do
 * not exist on standalone mongod) and a REAL Redis.
 *  - MONGO_TEST_URI: use an existing replica set instead of starting one.
 *  - otherwise a single-node MongoMemoryReplSet is started (binary downloaded once, cached).
 */
const redisReachable = (url: string) =>
  new Promise<boolean>((resolve) => {
    const { hostname, port } = new URL(url);
    const socket = net.connect({ host: hostname, port: Number(port || 6379) });
    socket.setTimeout(1500);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });

export default async function globalSetup() {
  const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/15';
  if (!(await redisReachable(redisUrl))) {
    throw new Error(
      `Integration tests need Redis at ${redisUrl}. Start it with:\n` +
        '  docker compose up -d redis      (from the repository root)\n' +
        'or set REDIS_URL to a reachable instance.',
    );
  }

  if (process.env.MONGO_TEST_URI) {
    process.env.MONGO_URI = process.env.MONGO_TEST_URI;
    return;
  }
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    ...(process.env.MONGOMS_VERSION ? { binary: { version: process.env.MONGOMS_VERSION } } : {}),
  });
  (globalThis as Record<string, unknown>).__MONGO_REPLSET__ = replSet;
  process.env.MONGO_URI = replSet.getUri();
}
