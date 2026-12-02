import path from 'node:path';
import express, { type Express, type Request } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env, isProduction, isTest } from './config/env';
import { requestContext } from './shared/middleware/request-context';
import { httpLogger, httpMetrics } from './shared/middleware/http-observability';
import { sanitizeInput } from './shared/middleware/sanitize';
import { requestTimeout } from './shared/middleware/timeout';
import { globalLimiter } from './shared/middleware/rate-limit';
import { errorHandler, notFoundHandler } from './shared/middleware/error-handler';
import { AppError } from './shared/errors/app-error';
import { healthRouter, metricsHandler } from './modules/health';
import { buildApiRouter } from './routes';
import { mountApiDocs } from './docs/swagger';

/**
 * Builds the Express application. Pure construction — no connections are opened here,
 * which lets tests create isolated app instances.
 */
export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.set('query parser', 'simple');

  app.use(requestContext);
  app.use(httpMetrics);
  if (!isTest) app.use(httpLogger);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      hsts: isProduction ? { maxAge: 31_536_000, includeSubDomains: true } : false,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  const corsOptions = {
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-CSRF-Token', 'X-Request-Id', 'X-Correlation-Id'],
    exposedHeaders: ['X-Request-Id', 'X-Correlation-Id', 'Idempotent-Replayed', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
    maxAge: 600,
  };
  app.use(
    cors<Request>((req, cb) => {
      const origin = req.headers.origin;
      // Browsers attach Origin to same-origin POSTs too (e.g. Swagger UI served from this API).
      // Those aren't cross-origin, so they must not be rejected by the cross-origin allowlist.
      const sameOrigin = origin === `${req.protocol}://${req.get('host')}`;
      if (!origin || sameOrigin || env.CORS_ORIGINS.includes(origin)) return cb(null, { ...corsOptions, origin: true });
      return cb(new AppError('FORBIDDEN', 'Origin not allowed by CORS policy'));
    }),
  );
  app.use(express.json({ limit: env.BODY_LIMIT, strict: true }));
  app.use(cookieParser());
  app.use(sanitizeInput);
  app.use(requestTimeout());

  app.use('/health', healthRouter);
  app.use('/metrics', metricsHandler);

  app.use('/api', globalLimiter());
  // Build the router BEFORE mounting docs: defineRoute() populates the OpenAPI registry as
  // routes are constructed, and mountApiDocs() snapshots that registry immediately.
  const apiRouter = buildApiRouter();
  if (env.SWAGGER_ENABLED) mountApiDocs(app);
  app.use('/api/v1', apiRouter);
  if (env.STATIC_DIR) mountWebApp(app, env.STATIC_DIR);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

/** Paths owned by the API; never answered with the web app. */
const API_PATHS = /^\/(api|health|metrics|socket\.io)(\/|$)/;

/**
 * Serves the built SPA from the same origin as the API, as the Nginx container does in the
 * Docker stack, so the SameSite=Strict auth cookies work on single-service hosts.
 */
function mountWebApp(app: Express, dir: string): void {
  const root = path.resolve(dir);
  const indexFile = path.join(root, 'index.html');
  app.use(
    express.static(root, {
      index: false,
      setHeaders: (res, file) => {
        // Vite fingerprints everything under assets/, so those files never change.
        const immutable = file.startsWith(path.join(root, 'assets') + path.sep);
        res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );
  // Client-side routing: any other page URL gets index.html.
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || API_PATHS.test(req.path)) return next();
    res.sendFile(indexFile, { headers: { 'Cache-Control': 'no-cache' } }, (err) => {
      if (err) next(err);
    });
  });
}
