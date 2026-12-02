import { getRedis, isRedisReady, redisKey } from './client';
import { logger } from '../logger/logger';
import { metrics } from '../metrics/metrics';

/**
 * Cache-aside helper. Every method FAILS OPEN: a Redis problem results in a cache miss,
 * never an error for the caller. Never use this for balances or any value that drives a
 * financial decision.
 */
const jitter = (ttl: number) => ttl + Math.floor(Math.random() * Math.max(1, Math.floor(ttl * 0.1)));

export const CacheKeys = {
  userProfile: (userId: string) => redisKey('user', userId, 'profile'),
  sessionActive: (sessionId: string) => redisKey('auth', 'session', sessionId),
  authState: (userId: string) => redisKey('auth', 'user', userId),
  recipient: (emailHash: string) => redisKey('recipient', emailHash),
  userDashboard: (userId: string) => redisKey('dash', userId),
  adminDashboard: () => redisKey('admin', 'dashboard'),
  adminAnalytics: (days: number) => redisKey('admin', 'analytics', days),
  transferLimits: () => redisKey('settings', 'transfer-limits'),
};

export const cache = {
  async get<T>(key: string): Promise<T | null> {
    const redis = getRedis();
    if (!redis || !isRedisReady()) {
      metrics.cacheOperationsTotal.inc({ op: 'get', result: 'bypass' });
      return null;
    }
    try {
      const raw = await redis.get(key);
      metrics.cacheOperationsTotal.inc({ op: 'get', result: raw === null ? 'miss' : 'hit' });
      return raw === null ? null : (JSON.parse(raw) as T);
    } catch (err) {
      metrics.cacheOperationsTotal.inc({ op: 'get', result: 'error' });
      logger.warn({ err: (err as Error).message, key }, 'cache get failed');
      return null;
    }
  },

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const redis = getRedis();
    if (!redis || !isRedisReady()) return;
    try {
      await redis.set(key, JSON.stringify(value), 'EX', jitter(ttlSeconds));
      metrics.cacheOperationsTotal.inc({ op: 'set', result: 'ok' });
    } catch (err) {
      metrics.cacheOperationsTotal.inc({ op: 'set', result: 'error' });
      logger.warn({ err: (err as Error).message, key }, 'cache set failed');
    }
  },

  async del(...keys: string[]): Promise<void> {
    const redis = getRedis();
    if (!redis || !isRedisReady() || keys.length === 0) return;
    try {
      await redis.del(...keys);
      metrics.cacheOperationsTotal.inc({ op: 'del', result: 'ok' });
    } catch (err) {
      metrics.cacheOperationsTotal.inc({ op: 'del', result: 'error' });
      logger.warn({ err: (err as Error).message, keys }, 'cache invalidation failed');
    }
  },

  /** Read-through: return cached value or load, store and return. */
  async getOrSet<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;
    const fresh = await loader();
    if (fresh !== null && fresh !== undefined) await this.set(key, fresh, ttlSeconds);
    return fresh;
  },
};
