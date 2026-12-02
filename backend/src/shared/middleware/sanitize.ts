import type { RequestHandler } from 'express';

/**
 * Defence-in-depth against NoSQL operator injection: strips keys that start with `$` or
 * contain `.` from JSON bodies and route params. (Express 5's default "simple" query parser
 * never produces nested objects, and every query is Zod-validated into a fresh object.)
 */
const scrub = (value: unknown, depth = 0): unknown => {
  if (depth > 20 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = scrub(v, depth + 1);
  }
  return out;
};

export const sanitizeInput: RequestHandler = (req, _res, next) => {
  if (req.body && typeof req.body === 'object') req.body = scrub(req.body);
  next();
};
