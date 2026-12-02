import type { ZodType } from 'zod';

export interface RouteDoc {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  summary: string;
  description?: string;
  tags: string[];
  auth?: 'bearer' | 'refresh-cookie' | 'none';
  roles?: string[];
  idempotencyKey?: boolean;
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
  successStatus?: number;
  errorCodes?: string[];
}

const routes: RouteDoc[] = [];
export const documentRoute = (doc: RouteDoc) => routes.push(doc);
export const documentedRoutes = (): readonly RouteDoc[] => routes;
