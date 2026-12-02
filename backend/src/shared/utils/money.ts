import { z } from 'zod';
import { AppError } from '../errors/app-error';

/**
 * Money is ALWAYS an integer number of minor units (paise, cents).
 *
 * Why plain `number` and not BigInt/Decimal128?  Integers are represented exactly in an
 * IEEE-754 double up to 2^53 − 1 (≈ ₹90 trillion in paise) and integer addition /
 * subtraction below that bound is exact. We never multiply or divide amounts, never parse
 * decimals with parseFloat, and every arithmetic result is checked with
 * Number.isSafeInteger. Formatting and decimal parsing use string/BigInt logic only.
 */

export const CURRENCY_EXPONENT: Record<string, number> = { INR: 2, USD: 2 };
export const CURRENCY_SYMBOL: Record<string, string> = { INR: '₹', USD: '$' };

export const isValidMinorAmount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

export const assertMinorAmount = (n: unknown, field = 'amount'): number => {
  if (!isValidMinorAmount(n)) {
    throw new AppError('INVALID_AMOUNT', `${field} must be a positive integer number of minor units`);
  }
  return n;
};

const assertSafe = (n: number): number => {
  if (!Number.isSafeInteger(n)) throw new AppError('INVALID_AMOUNT', 'Amount arithmetic overflowed the safe integer range');
  return n;
};

export const addMinor = (a: number, b: number): number => assertSafe(assertSafe(a) + assertSafe(b));
export const subtractMinor = (a: number, b: number): number => assertSafe(assertSafe(a) - assertSafe(b));
export const sumMinor = (values: number[]): number => values.reduce((acc, v) => addMinor(acc, v), 0);

/**
 * Parses a human decimal string ("1,234.50") into minor units using string arithmetic.
 * Rejects more fractional digits than the currency allows.
 */
export const parseMajorToMinor = (input: string, currency: string): number => {
  const exponent = CURRENCY_EXPONENT[currency];
  if (exponent === undefined) throw new AppError('INVALID_CURRENCY', `Unsupported currency ${currency}`);
  const cleaned = input.trim().replace(/,/g, '');
  const match = /^(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) throw new AppError('INVALID_AMOUNT', 'Amount must be a positive decimal number');
  const [, whole, frac = ''] = match;
  if (frac.length > exponent) {
    throw new AppError('INVALID_AMOUNT', `${currency} supports at most ${exponent} decimal places`);
  }
  const minor = BigInt(whole!) * 10n ** BigInt(exponent) + BigInt(frac.padEnd(exponent, '0') || '0');
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new AppError('INVALID_AMOUNT', 'Amount is too large');
  return Number(minor);
};

/** Formats minor units as a decimal string ("123456" → "1,234.56") without floats. */
export const formatMinor = (minor: number, currency: string, opts: { symbol?: boolean } = {}): string => {
  const exponent = CURRENCY_EXPONENT[currency] ?? 2;
  const negative = minor < 0;
  const abs = BigInt(Math.abs(minor));
  const base = 10n ** BigInt(exponent);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(exponent, '0');
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  const grouped = new Intl.NumberFormat(locale).format(whole);
  const symbol = opts.symbol === false ? '' : (CURRENCY_SYMBOL[currency] ?? `${currency} `);
  return `${negative ? '-' : ''}${symbol}${grouped}${exponent > 0 ? `.${frac}` : ''}`;
};

/** Zod schema for API amounts: positive safe integer minor units. */
export const minorAmountSchema = z
  .number({ error: 'amount must be a number of minor units (e.g. 10000 = ₹100.00)' })
  .int('amount must be an integer number of minor units — decimals are not accepted')
  .positive('amount must be greater than zero')
  .max(Number.MAX_SAFE_INTEGER, 'amount is too large');
