import type { RequestHandler } from 'express';
import { AppError } from '../../shared/errors/app-error';
import { IDEMPOTENCY_KEY_PATTERN } from './idempotency.service';

/** Every money-moving POST must carry a well-formed Idempotency-Key header. */
export const requireIdempotencyKey: RequestHandler = (req, _res, next) => {
  const key = req.get('idempotency-key');
  if (!key) throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required for this operation');
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppError('IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key must be 8–128 characters of [A-Za-z0-9_-]');
  }
  req.idempotencyKey = key;
  next();
};
