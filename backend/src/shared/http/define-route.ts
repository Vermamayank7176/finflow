import type { RequestHandler, Router } from 'express';
import { documentRoute, type RouteDoc } from '../../docs/registry';
import { validate } from '../middleware/validate';

export interface RouteDefinition extends Omit<RouteDoc, 'path'> {
  path: string;
  /** Middleware that runs BEFORE validation (authentication, authorization, rate limits). */
  middleware?: RequestHandler[];
  handler: RequestHandler;
}

/**
 * Mounts a route and records its OpenAPI description from the SAME Zod schemas used for
 * validation — documentation cannot drift from behaviour.
 */
export function defineRoute(router: Router, basePath: string, def: RouteDefinition): void {
  const chain: RequestHandler[] = [...(def.middleware ?? [])];
  if (def.body || def.query || def.params) chain.push(validate({ body: def.body, query: def.query, params: def.params }));
  chain.push(def.handler);
  router[def.method](def.path, ...chain);
  const { middleware: _m, handler: _h, ...doc } = def;
  documentRoute({ ...doc, path: `${basePath}${def.path}` });
}
