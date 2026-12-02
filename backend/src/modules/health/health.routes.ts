import { Router } from 'express';
import { env } from '../../config/env';
import { registry } from '../../infrastructure/metrics/metrics';
import { AppError } from '../../shared/errors/app-error';
import { timingSafeEqualStr } from '../../shared/utils/crypto';
import { getHealth } from './health.service';

let shuttingDown = false;
export const markShuttingDown = () => {
  shuttingDown = true;
};

export const healthRouter = Router();

/** Liveness: the process is running and the event loop responds. Never checks dependencies. */
healthRouter.get('/live', (_req, res) => {
  res.json({ status: 'up', uptimeSeconds: Math.round(process.uptime()) });
});

/** Readiness: can this instance take traffic? False while shutting down or if MongoDB is down. */
healthRouter.get('/ready', async (_req, res) => {
  const health = await getHealth();
  const ready = health.ready && !shuttingDown;
  res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', components: health.components });
});

/** Full component health. */
healthRouter.get('/', async (_req, res) => {
  const health = await getHealth();
  res.status(health.ready ? 200 : 503).json(health);
});

export const metricsHandler = Router().get('/', async (req, res) => {
  if (env.METRICS_TOKEN) {
    const token = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
    if (!timingSafeEqualStr(token, env.METRICS_TOKEN)) throw new AppError('UNAUTHORIZED', 'Metrics token required');
  }
  res.set('Content-Type', registry.contentType);
  res.send(await registry.metrics());
});
