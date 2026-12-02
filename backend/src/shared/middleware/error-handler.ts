import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { isProduction } from '../../config/env';
import { logger } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/metrics/metrics';
import { getContext } from '../context/request-context';
import { AppError, isAppError } from '../errors/app-error';
import type { ErrorEnvelope } from '../http/response';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError('ROUTE_NOT_FOUND', `Route ${req.method} ${req.path} not found`));
};

/** Translates framework / driver errors into AppErrors. Unknown errors stay unknown. */
const normalize = (err: unknown): AppError | null => {
  if (isAppError(err)) return err;
  const e = err as { type?: string; status?: number; code?: number; name?: string };
  if (e?.type === 'entity.parse.failed') return new AppError('INVALID_JSON', 'Request body is not valid JSON');
  if (e?.type === 'entity.too.large') return new AppError('PAYLOAD_TOO_LARGE', 'Request body is too large');
  if (err instanceof mongoose.Error.CastError) return new AppError('VALIDATION_ERROR', `Invalid value for ${err.path}`);
  if (err instanceof mongoose.Error.ValidationError) {
    return new AppError(
      'VALIDATION_ERROR',
      'Data validation failed',
      Object.values(err.errors).map((x) => ({ path: x.path, message: x.message })),
    );
  }
  return null;
};

/**
 * Centralised error handler. Operational errors return their code and message. Anything
 * else is a bug: full details are logged server-side, the client gets a generic 500 and
 * the request ID to quote to support. Stack traces are never sent in production.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const appError = normalize(err);
  const requestId = getContext()?.requestId;

  if (appError) {
    if (appError.statusCode >= 500) logger.error({ err, code: appError.code }, appError.message);
    else logger.debug({ code: appError.code, path: req.path }, appError.message);
    metrics.httpErrorsTotal.inc({ code: appError.code, status: String(appError.statusCode) });
    const body: ErrorEnvelope = { success: false, error: appError.toJSON(), requestId };
    res.status(appError.statusCode).json(body);
    return;
  }

  logger.error({ err, path: req.path, method: req.method }, 'Unhandled error');
  metrics.httpErrorsTotal.inc({ code: 'INTERNAL_SERVER_ERROR', status: '500' });
  if (res.headersSent) return;
  const body: ErrorEnvelope = {
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred. Please try again later.',
      ...(isProduction ? {} : { details: { name: (err as Error)?.name, message: (err as Error)?.message } }),
    },
    requestId,
  };
  res.status(500).json(body);
};
