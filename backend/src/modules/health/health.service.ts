import { pingDatabase } from '../../infrastructure/database/connection';
import { pingRedis } from '../../infrastructure/redis/client';
import { env } from '../../config/env';

export type CheckStatus = 'up' | 'down' | 'degraded' | 'disabled';
export interface CheckResult {
  status: CheckStatus;
  latencyMs?: number;
  details?: Record<string, unknown>;
}
type Check = () => Promise<CheckResult>;

/**
 * Health aggregation. Only CRITICAL checks affect readiness: MongoDB holds all financial
 * state, so without it we cannot serve. Redis and Kafka are non-critical — the API keeps
 * serving (caches miss, events buffer in the outbox) and reports "degraded".
 */
const checks = new Map<string, { fn: Check; critical: boolean }>();

export const registerHealthCheck = (name: string, fn: Check, critical = false) => checks.set(name, { fn, critical });

const timed = async (fn: () => Promise<boolean>): Promise<CheckResult> => {
  const start = Date.now();
  const ok = await fn().catch(() => false);
  return { status: ok ? 'up' : 'down', latencyMs: Date.now() - start };
};

registerHealthCheck('mongodb', () => timed(pingDatabase), true);
registerHealthCheck('redis', async () => (env.REDIS_ENABLED ? timed(pingRedis) : { status: 'disabled' }));

export async function getHealth() {
  const entries = await Promise.all(
    [...checks.entries()].map(async ([name, { fn, critical }]) => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<CheckResult>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'down', details: { timeout: true } }), 3_000);
      });
      const result = await Promise.race([fn(), timeout])
        .catch((): CheckResult => ({ status: 'down' }))
        .finally(() => clearTimeout(timer));
      return [name, { ...result, critical }] as const;
    }),
  );
  const components = Object.fromEntries(entries);
  const criticalDown = entries.some(([, r]) => r.critical && r.status === 'down');
  const anyDown = entries.some(([, r]) => r.status === 'down' || r.status === 'degraded');
  return {
    status: criticalDown ? 'down' : anyDown ? 'degraded' : 'up',
    ready: !criticalDown,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    components,
  };
}
