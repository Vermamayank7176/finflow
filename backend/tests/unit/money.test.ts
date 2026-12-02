import {
  addMinor,
  assertMinorAmount,
  formatMinor,
  isValidMinorAmount,
  minorAmountSchema,
  parseMajorToMinor,
  subtractMinor,
  sumMinor,
} from '../../src/shared/utils/money';
import { canonicalJson } from '../../src/shared/utils/crypto';

describe('money (integer minor units)', () => {
  it('accepts only positive safe integers', () => {
    expect(isValidMinorAmount(10000)).toBe(true);
    for (const bad of [0, -1, 1.5, 0.1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '100', null]) {
      expect(isValidMinorAmount(bad)).toBe(false);
    }
    expect(() => assertMinorAmount(-5)).toThrow(expect.objectContaining({ code: 'INVALID_AMOUNT' }));
  });

  it('parses decimal strings without floating point', () => {
    expect(parseMajorToMinor('100', 'INR')).toBe(10000);
    expect(parseMajorToMinor('1,234.5', 'INR')).toBe(123450);
    expect(parseMajorToMinor('0.10', 'INR')).toBe(10);
    // the classic float trap: 0.1 + 0.2 — never happens with string parsing
    expect(parseMajorToMinor('0.1', 'INR') + parseMajorToMinor('0.2', 'INR')).toBe(30);
    expect(parseMajorToMinor('19.99', 'USD')).toBe(1999);
  });

  it('rejects invalid decimal input', () => {
    for (const bad of ['', 'abc', '-5', '1.234', '1e5', '1..2', ' . ']) {
      expect(() => parseMajorToMinor(bad, 'INR')).toThrow();
    }
    expect(() => parseMajorToMinor('10', 'XYZ')).toThrow(expect.objectContaining({ code: 'INVALID_CURRENCY' }));
  });

  it('formats minor units exactly, including large values', () => {
    expect(formatMinor(123456, 'INR')).toBe('₹1,234.56');
    expect(formatMinor(10000000, 'INR')).toBe('₹1,00,000.00');
    expect(formatMinor(5, 'USD')).toBe('$0.05');
    expect(formatMinor(-2050, 'INR')).toBe('-₹20.50');
    expect(formatMinor(Number.MAX_SAFE_INTEGER, 'USD', { symbol: false })).toBe('90,071,992,547,409.91');
  });

  it('guards arithmetic against overflow', () => {
    expect(addMinor(100, 250)).toBe(350);
    expect(subtractMinor(100, 250)).toBe(-150);
    expect(sumMinor([1, 2, 3])).toBe(6);
    expect(() => addMinor(Number.MAX_SAFE_INTEGER, 1)).toThrow();
  });

  it('API schema rejects decimals, zero, negatives and strings', () => {
    expect(minorAmountSchema.safeParse(100).success).toBe(true);
    for (const bad of [100.5, 0, -100, '100', null]) {
      expect(minorAmountSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('canonicalJson', () => {
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { y: 1, x: 2 }] } })).toBe(
      canonicalJson({ a: { c: [3, { x: 2, y: 1 }], d: 2 }, b: 1 }),
    );
  });
  it('drops undefined values', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});
