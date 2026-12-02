import type { RequestHandler } from 'express';
import { runWithContext } from '../context/request-context';
import { uuid } from '../utils/crypto';

const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Assigns a request ID (per hop) and a correlation ID (end-to-end, propagated into events)
 * and binds them to AsyncLocalStorage for the rest of the request.
 */
export const requestContext: RequestHandler = (req, res, next) => {
  const incomingRequestId = req.get('x-request-id');
  const incomingCorrelationId = req.get('x-correlation-id');
  const requestId = incomingRequestId && SAFE_ID.test(incomingRequestId) ? incomingRequestId : uuid();
  const correlationId = incomingCorrelationId && SAFE_ID.test(incomingCorrelationId) ? incomingCorrelationId : requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', correlationId);
  runWithContext({ requestId, correlationId, ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 256) }, () => next());
};
