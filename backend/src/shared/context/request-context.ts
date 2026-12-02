import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request (or per-job / per-event) context propagated through async calls.
 * The logger reads it so every log line carries requestId / correlationId / userId
 * without threading them through function arguments.
 */
export interface RequestContext {
  requestId: string;
  correlationId: string;
  userId?: string;
  role?: string;
  ip?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const runWithContext = <T>(ctx: RequestContext, fn: () => T): T => storage.run(ctx, fn);

export const getContext = (): RequestContext | undefined => storage.getStore();

/** Mutates the active context (e.g. after authentication resolves the user). */
export const setContextValues = (values: Partial<RequestContext>): void => {
  const ctx = storage.getStore();
  if (ctx) Object.assign(ctx, values);
};
