import type { Request, RequestHandler } from 'express';
import {
  rateLimit,
  ipKeyGenerator,
  MemoryStore,
  type ClientRateLimitInfo,
  type IncrementResponse,
  type Options,
  type Store,
} from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { env } from '../../config/env';
import { getRedis, isRedisReady, redisKey } from '../../infrastructure/redis/client';
import { logger } from '../../infrastructure/logger/logger';
import { AppError } from '../errors/app-error';

/**
 * Rate-limit store that uses Redis (shared across all API instances) and degrades to a
 * per-instance in-memory store while Redis is unavailable — limits stay enforced, just less
 * globally precise, instead of failing open or failing every request.
 */
class ResilientStore implements Store {
  private readonly memory = new MemoryStore();
  private redisStore: RedisStore | null = null;
  private options!: Options;
  readonly localKeys = false;

  constructor(private readonly name: string) {}

  init(options: Options): void {
    this.options = options;
    this.memory.init(options);
  }

  private redis(): RedisStore | null {
    const client = getRedis();
    if (!client || !isRedisReady()) return null;
    if (!this.redisStore) {
      const store = new RedisStore({
        prefix: `${redisKey('rl', this.name)}:`,
        sendCommand: (command: string, ...args: string[]) => client.call(command, ...args) as Promise<RedisReply>,
      });
      // v6 starts loading its Lua scripts in init(); failures are retried on first use,
      // so swallow the eager rejection to avoid an unhandled-rejection warning.
      store.init(this.options);
      store.incrementScriptSha?.catch(() => undefined);
      store.getScriptSha?.catch(() => undefined);
      this.redisStore = store;
    }
    return this.redisStore;
  }

  private async attempt<T>(op: (s: Store) => Promise<T> | T): Promise<T> {
    const store = this.redis();
    if (store) {
      try {
        return await op(store);
      } catch (err) {
        logger.warn({ err: (err as Error).message, limiter: this.name }, 'Redis rate-limit store failed; using memory');
      }
    }
    return op(this.memory);
  }

  increment(key: string): Promise<IncrementResponse> {
    return this.attempt((s) => s.increment(key));
  }
  decrement(key: string): Promise<void> {
    return this.attempt((s) => s.decrement(key));
  }
  resetKey(key: string): Promise<void> {
    return this.attempt((s) => s.resetKey(key));
  }
  get(key: string): Promise<ClientRateLimitInfo | undefined> {
    return this.attempt((s) => (s.get ? s.get(key) : undefined));
  }
}

export const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? '0.0.0.0');

interface LimiterOptions {
  name: string;
  windowMs: number;
  limit: number;
  keyGenerator?: (req: Request) => string;
  skipSuccessfulRequests?: boolean;
  message?: string;
}

export const createLimiter = ({
  name,
  windowMs,
  limit,
  keyGenerator = clientIp,
  skipSuccessfulRequests = false,
  message = 'Too many requests. Please slow down and try again later.',
}: LimiterOptions): RequestHandler => {
  if (!env.RATE_LIMIT_ENABLED) return (_req, _res, next) => next();
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator,
    skipSuccessfulRequests,
    store: new ResilientStore(name),
    handler: (_req, _res, next) => next(new AppError('RATE_LIMITED', message)),
  });
};

/** Global per-IP ceiling. */
export const globalLimiter = () =>
  createLimiter({ name: 'global', windowMs: 60_000, limit: env.RATE_LIMIT_GLOBAL_PER_MINUTE });

/** Login/registration/refresh: per IP + submitted email to slow credential stuffing. */
export const authLimiter = () =>
  createLimiter({
    name: 'auth',
    windowMs: 15 * 60_000,
    limit: env.RATE_LIMIT_AUTH_PER_15_MINUTES,
    keyGenerator: (req) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().slice(0, 254) : '';
      return `${clientIp(req)}|${email}`;
    },
    message: 'Too many authentication attempts. Try again later.',
  });

/** Money movement: per authenticated user (never per client-supplied ID). */
export const transferLimiter = () =>
  createLimiter({
    name: 'transfer',
    windowMs: 60_000,
    limit: env.RATE_LIMIT_TRANSFERS_PER_MINUTE,
    keyGenerator: (req) => (req.auth ? `user:${req.auth.userId}` : clientIp(req)),
    message: 'Too many money-movement requests. Please wait a minute.',
  });
