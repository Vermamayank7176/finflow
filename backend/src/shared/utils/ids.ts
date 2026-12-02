import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { utcDay } from './time';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const randomBase32 = (length: number): string => {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += CROCKFORD[bytes[i]! % 32];
  return out;
};

/** Human-readable transaction reference, e.g. FF-20261201-8KQ3ZP7M. Unique index enforces uniqueness. */
export const generateReference = (date = new Date()): string =>
  `FF-${utcDay(date).replace(/-/g, '')}-${randomBase32(8)}`;

export const isObjectId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);

export const toObjectId = (v: string | Types.ObjectId): Types.ObjectId =>
  typeof v === 'string' ? new Types.ObjectId(v) : v;
