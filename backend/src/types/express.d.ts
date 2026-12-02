import type { AuthContext } from '../modules/auth/auth.types';

declare global {
  namespace Express {
    interface Request {
      /** Populated by the validate() middleware with Zod-parsed values. */
      validated?: { body?: unknown; query?: unknown; params?: unknown };
      /** Populated by authenticate(). Never derived from client-supplied IDs. */
      auth?: AuthContext;
      /** Validated Idempotency-Key header (money-moving endpoints). */
      idempotencyKey?: string;
    }
  }
}

export {};
