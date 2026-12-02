import { Redis } from 'ioredis';
import { env } from '../../config/env';
import { logger } from '../logger/logger';
import { metrics } from '../metrics/metrics';

/**
 * Redis is an OPTIONAL, non-authoritative dependency (cache, rate limits, socket fan-out).
 * Commands fail fast while disconnected (no offline queue) so a Redis outage degrades
 * features instead of hanging requests. ioredis reconnects automatically with backoff.
 */
let client: Redis | null = null;

export const redisKey = (...parts: (string | number)[]) => `${env.REDIS_KEY_PREFIX}${parts.join(':')}`;

export function createRedisConnection(name: string): Redis {
  const conn = new Redis(env.REDIS_URL, {
    connectionName: `${env.APP_NAME}:${name}`,
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 2_000,
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  });
  conn.on('ready', () => {
    metrics.dependencyUp.set({ dependency: 'redis' }, 1);
    logger.info({ name }, 'Redis ready');
  });
  conn.on('end', () => metrics.dependencyUp.set({ dependency: 'redis' }, 0));
  conn.on('reconnecting', () => logger.warn({ name }, 'Redis reconnecting'));
  conn.on('error', (err) => {
    metrics.dependencyUp.set({ dependency: 'redis' }, 0);
    logger.warn({ name, err: err.message }, 'Redis error');
  });
  return conn;
}

export async function connectRedis(): Promise<Redis | null> {
  if (!env.REDIS_ENABLED) {
    logger.warn('Redis disabled by configuration — caching and distributed rate limiting are off');
    return null;
  }
  client = createRedisConnection('main');
  try {
    await client.connect();
  } catch (err) {
    // Not fatal: the client keeps reconnecting in the background.
    logger.error({ err: (err as Error).message }, 'Redis unavailable at startup — continuing in degraded mode');
  }
  return client;
}

export const getRedis = (): Redis | null => client;

export const isRedisReady = (): boolean => client?.status === 'ready';

export async function pingRedis(): Promise<boolean> {
  if (!client || client.status !== 'ready') return false;
  try {
    return (await client.ping()) === 'PONG';
  } catch {
    return false;
  }
}

export async function disconnectRedis(): Promise<void> {
  if (client) {
    await client.quit().catch(() => client?.disconnect());
    client = null;
  }
}
