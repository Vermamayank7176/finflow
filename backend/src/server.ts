import http from 'node:http';
import { env, hasRole } from './config/env';
import { logger } from './infrastructure/logger/logger';
import { connectDatabase, disconnectDatabase } from './infrastructure/database/connection';
import { initDatabase } from './infrastructure/database/init';
import { connectRedis, disconnectRedis } from './infrastructure/redis/client';
import { closeSocketServer, createSocketServer } from './infrastructure/socket/socket-server';
import { createApp } from './app';
import { CONSUMERS, registerPipelineHealthChecks } from './bootstrap/runtime';
import { verifyAccessContext } from './modules/auth';
import { getEventBus } from './modules/events';
import { markShuttingDown } from './modules/health';
import { OutboxWorker, outboxService } from './modules/outbox';
import { walletService } from './modules/wallets';
import { startJobs } from './jobs';

type Stopper = { name: string; stop: () => Promise<void> | void };
const stoppers: Stopper[] = [];
const intervals: NodeJS.Timeout[] = [];

async function main() {
  logger.info({ env: env.NODE_ENV, roles: env.PROCESS_ROLES, transport: env.EVENT_BUS_TRANSPORT }, 'Starting FinFlow API');

  // 1. Source of truth first: refuse to start without a transaction-capable MongoDB.
  await connectDatabase();
  await initDatabase();
  await walletService.bootstrapSystemWallets();
  stoppers.push({ name: 'mongodb', stop: disconnectDatabase });

  // 2. Optional, non-authoritative dependencies (degrade, never block startup).
  await connectRedis();
  stoppers.push({ name: 'redis', stop: disconnectRedis });

  // 3. Event pipeline: bus (Kafka connects in the background), consumers, outbox relay.
  const bus = getEventBus();
  await bus.start(CONSUMERS, { consume: hasRole('consumers') });
  registerPipelineHealthChecks(bus);
  stoppers.push({ name: 'event-bus', stop: () => bus.stop() });

  if (hasRole('outbox')) {
    const worker = new OutboxWorker(bus);
    worker.start();
    stoppers.push({ name: 'outbox-worker', stop: () => worker.stop() });
  }
  intervals.push(setInterval(() => void outboxService.stats().catch(() => undefined), 15_000));
  intervals.push(setInterval(() => void bus.consumerLag().catch(() => undefined), 30_000));

  // 4. Scheduled jobs (lease-locked, safe with many instances).
  if (hasRole('jobs') && env.JOBS_ENABLED) {
    const jobs = startJobs();
    stoppers.push({ name: 'jobs', stop: () => jobs.stop() });
  }

  // 5. HTTP + WebSocket.
  const app = createApp();
  const server = http.createServer(app);
  server.requestTimeout = env.REQUEST_TIMEOUT_MS + 5_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 65_000; // > typical load-balancer idle timeout
  await createSocketServer(server, verifyAccessContext);
  stoppers.push({ name: 'socket.io', stop: closeSocketServer });

  await new Promise<void>((resolve) => server.listen(env.PORT, resolve));
  logger.info({ port: env.PORT }, 'HTTP server listening');
  // Stoppers run in reverse, so the HTTP server stops accepting work FIRST.
  stoppers.push({
    name: 'http',
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  });
}

let stopping = false;
async function shutdown(signal: string, exitCode = 0) {
  if (stopping) return;
  stopping = true;
  markShuttingDown(); // readiness → 503 so the load balancer drains this instance
  logger.info({ signal }, 'Graceful shutdown started');
  intervals.forEach(clearInterval);
  const hardKill = setTimeout(() => {
    logger.error('Graceful shutdown timed out — forcing exit');
    process.exit(1);
  }, 25_000);
  hardKill.unref();

  for (const s of [...stoppers].reverse()) {
    try {
      await s.stop();
      logger.info({ component: s.name }, 'stopped');
    } catch (err) {
      logger.error({ err, component: s.name }, 'error while stopping');
    }
  }
  logger.info('Shutdown complete');
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'Unhandled promise rejection'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception — shutting down');
  void shutdown('uncaughtException', 1);
});

main().catch((err) => {
  logger.fatal({ err }, 'Startup failed');
  process.exit(1);
});
