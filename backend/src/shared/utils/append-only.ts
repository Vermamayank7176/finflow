import type { Schema } from 'mongoose';
import { AppError } from '../errors/app-error';

const MUTATING_QUERY_OPS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;

/**
 * Makes a Mongoose model append-only: inserts are allowed, every update / replace / delete
 * path throws. Used for the ledger and the audit log.
 */
export function makeAppendOnly(schema: Schema, label: string): void {
  const reject = () => {
    throw new AppError('OPERATION_NOT_ALLOWED', `${label} records are immutable and cannot be modified or deleted`);
  };
  for (const op of MUTATING_QUERY_OPS) {
    schema.pre(op, { document: false, query: true }, reject);
  }
  schema.pre(['deleteOne', 'updateOne'], { document: true, query: false }, reject);
  schema.pre('bulkWrite', reject);
  schema.pre('save', function () {
    if (!this.isNew) reject();
  });
}
