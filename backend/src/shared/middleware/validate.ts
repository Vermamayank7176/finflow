import type { Request, RequestHandler } from 'express';
import { z, type ZodType } from 'zod';
import { AppError, ValidationError } from '../errors/app-error';

interface Schemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

const formatIssues = (error: z.ZodError) =>
  error.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code }));

/**
 * Validates and coerces request parts with Zod. Unknown keys are stripped (z.object default),
 * which also neutralises injected Mongo operators. Amount/currency problems surface as the
 * domain codes INVALID_AMOUNT / INVALID_CURRENCY instead of a generic VALIDATION_ERROR.
 */
export const validate =
  (schemas: Schemas): RequestHandler =>
  (req, _res, next) => {
    req.validated = {};
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(part === 'body' ? (req.body ?? {}) : req[part]);
      if (!result.success) {
        const details = formatIssues(result.error);
        const first = details[0]?.path ?? '';
        if (part === 'body' && /(^|\.)amount$/.test(first)) {
          throw new AppError('INVALID_AMOUNT', details[0]!.message, details);
        }
        if (part === 'body' && /(^|\.)currency$/.test(first)) {
          throw new AppError('INVALID_CURRENCY', details[0]!.message, details);
        }
        throw new ValidationError(details);
      }
      req.validated[part] = result.data;
    }
    next();
  };

export const validated = <T>(req: Request, part: 'body' | 'query' | 'params'): T => req.validated?.[part] as T;

export const objectIdParam = (name: string) =>
  z.object({ [name]: z.string().regex(/^[a-f0-9]{24}$/i, `${name} must be a valid id`) });
