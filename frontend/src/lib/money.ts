/**
 * Money helpers — integer minor units only (paise / cents). Mirrors the backend:
 * decimal input is parsed with string/BigInt arithmetic, never parseFloat, and formatting
 * never divides floats. The SERVER remains the source of truth for every amount.
 */
export const CURRENCY_EXPONENT: Record<string, number> = { INR: 2, USD: 2 };
const SYMBOL: Record<string, string> = { INR: '₹', USD: '$' };

export class MoneyParseError extends Error {}

export function parseMajorToMinor(input: string, currency: string): number {
  const exponent = CURRENCY_EXPONENT[currency] ?? 2;
  const cleaned = input.trim().replace(/,/g, '');
  const match = /^(\d+)(?:\.(\d*))?$/.exec(cleaned);
  if (!match) throw new MoneyParseError('Enter a valid amount, e.g. 250 or 250.50');
  const [, whole, frac = ''] = match;
  if (frac.length > exponent) throw new MoneyParseError(`At most ${exponent} decimal places`);
  const minor = BigInt(whole!) * 10n ** BigInt(exponent) + BigInt(frac.padEnd(exponent, '0') || '0');
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new MoneyParseError('Amount is too large');
  return Number(minor);
}

export function formatMinor(minor: number, currency: string, opts: { symbol?: boolean; sign?: boolean } = {}): string {
  const exponent = CURRENCY_EXPONENT[currency] ?? 2;
  const negative = minor < 0;
  const abs = BigInt(Math.abs(Math.trunc(minor)));
  const base = 10n ** BigInt(exponent);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(exponent, '0');
  const grouped = new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US').format(whole);
  const symbol = opts.symbol === false ? '' : (SYMBOL[currency] ?? `${currency} `);
  const sign = negative ? '-' : opts.sign && minor > 0 ? '+' : '';
  return `${sign}${symbol}${grouped}${exponent ? `.${frac}` : ''}`;
}

/** Compact axis labels for charts (₹1.2L, ₹3.4K) — display only, never used for logic. */
export function compactMinor(minor: number, currency: string): string {
  const major = Number(BigInt(Math.trunc(minor)) / 10n ** BigInt(CURRENCY_EXPONENT[currency] ?? 2));
  return `${SYMBOL[currency] ?? ''}${new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(major)}`;
}
