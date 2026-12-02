import { ErrorCodes, type ErrorCode } from './error-codes';

/**
 * Base class for every expected (operational) error. Anything that is not an AppError
 * reaching the error handler is treated as a bug: logged with stack, returned as a
 * generic INTERNAL_SERVER_ERROR.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;
  readonly isOperational = true;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = ErrorCodes[code];
    this.details = details;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...(this.details !== undefined ? { details: this.details } : {}) };
  }
}

export class ValidationError extends AppError {
  constructor(details: unknown, message = 'Request validation failed') {
    super('VALIDATION_ERROR', message, details);
  }
}

export class NotFoundError extends AppError {
  constructor(code: ErrorCode = 'NOT_FOUND', message = 'Resource not found') {
    super(code, message);
  }
}

export class UnauthorizedError extends AppError {
  constructor(code: ErrorCode = 'UNAUTHORIZED', message = 'Authentication required') {
    super(code, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action', code: ErrorCode = 'FORBIDDEN') {
    super(code, message);
  }
}

export class ConflictError extends AppError {}

/**
 * A business-rule rejection of a money movement (insufficient balance, frozen wallet,
 * limit exceeded…). The transfer engine records these as FAILED transactions.
 */
export class BusinessRuleError extends AppError {}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;
