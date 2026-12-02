import type { RequestHandler } from 'express';
import { env } from '../../config/env';
import { AppError } from '../errors/app-error';

/**
 * Responds 503 if a handler exceeds the request budget. The underlying work (e.g. a DB
 * transaction) is NOT cancelled; money-moving endpoints are idempotent so the client can
 * safely retry with the same Idempotency-Key and receive the real outcome.
 */
export const requestTimeout =
  (ms = env.REQUEST_TIMEOUT_MS): RequestHandler =>
  (_req, res, next) => {
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        const err = new AppError('REQUEST_TIMEOUT', 'The request took too long. Retry safely with the same Idempotency-Key.');
        res.status(err.statusCode).json({ success: false, error: err.toJSON() });
      }
    }, ms);
    timer.unref();
    const clear = () => clearTimeout(timer);
    res.on('finish', clear);
    res.on('close', clear);
    next();
  };
