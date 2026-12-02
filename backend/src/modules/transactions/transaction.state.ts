import { AppError } from '../../shared/errors/app-error';
import type { TransactionStatus } from './transaction.model';

/**
 * Transaction state machine. Terminal states never change. Every transition in the
 * repository is a conditional update on the current status, so concurrent actors cannot
 * drive one transaction into two terminal states.
 */
export const TRANSITIONS: Record<TransactionStatus, readonly TransactionStatus[]> = {
  PENDING: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['COMPLETED', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

export const isTerminal = (s: TransactionStatus) => TRANSITIONS[s].length === 0;

export const canTransition = (from: TransactionStatus, to: TransactionStatus) => TRANSITIONS[from].includes(to);

export const assertTransition = (from: TransactionStatus, to: TransactionStatus) => {
  if (!canTransition(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', `Transaction cannot move from ${from} to ${to}`);
  }
};

/** Statuses from which `to` may be reached — used as the filter of conditional updates. */
export const sourcesFor = (to: TransactionStatus): TransactionStatus[] =>
  (Object.keys(TRANSITIONS) as TransactionStatus[]).filter((from) => canTransition(from, to));
