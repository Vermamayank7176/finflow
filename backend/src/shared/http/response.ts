import type { Response } from 'express';
import { getContext } from '../context/request-context';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: { pagination?: PaginationMeta; [k: string]: unknown };
  requestId?: string;
}

export interface ErrorEnvelope {
  success: false;
  error: { code: string; message: string; details?: unknown };
  requestId?: string;
}

export const envelope = <T>(data: T, meta?: SuccessEnvelope<T>['meta']): SuccessEnvelope<T> => ({
  success: true,
  data,
  ...(meta ? { meta } : {}),
  requestId: getContext()?.requestId,
});

export const sendSuccess = <T>(res: Response, data: T, status = 200, meta?: SuccessEnvelope<T>['meta']) =>
  res.status(status).json(envelope(data, meta));

export const sendCreated = <T>(res: Response, data: T) => sendSuccess(res, data, 201);

export const sendPaginated = <T>(res: Response, items: T[], pagination: PaginationMeta) =>
  res.status(200).json(envelope(items, { pagination }));
