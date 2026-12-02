import type { Request, RequestHandler } from 'express';
import pinoHttp from 'pino-http';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { getContext } from '../context/request-context';

/** Low-cardinality route label: the matched route pattern, never the raw URL. */
export const routeLabel = (req: Request): string =>
  req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : req.baseUrl || 'unmatched';

export const httpMetrics: RequestHandler = (req, res, next) => {
  const end = metrics.httpRequestDuration.startTimer();
  res.on('finish', () => {
    const labels = { method: req.method, route: routeLabel(req), status: String(res.statusCode) };
    end(labels);
    metrics.httpRequestsTotal.inc(labels);
  });
  next();
};

export const httpLogger = pinoHttp({
  logger,
  genReqId: (req, res) => (res.getHeader('X-Request-Id') as string) ?? getContext()?.requestId ?? 'unknown',
  customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
  autoLogging: { ignore: (req) => req.url === '/health/live' || req.url === '/metrics' },
  serializers: {
    req: (req) => ({ method: req.method, url: req.url, remoteAddress: req.remoteAddress }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
  customSuccessMessage: (req, res, responseTime) => `${req.method} ${req.url} ${res.statusCode} ${Math.round(responseTime)}ms`,
});
