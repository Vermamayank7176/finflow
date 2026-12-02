import { describe, expect, it } from 'vitest';
import { compactMinor, formatMinor, parseMajorToMinor } from './money';

describe('money (frontend mirror of the server rules)', () => {
  it('parses decimal input into integer minor units without floats', () => {
    expect(parseMajorToMinor('250', 'INR')).toBe(25_000);
    expect(parseMajorToMinor('250.5', 'INR')).toBe(25_050);
    expect(parseMajorToMinor('1,00,000.99', 'INR')).toBe(10_000_099);
    expect(parseMajorToMinor('0.1', 'INR') + parseMajorToMinor('0.2', 'INR')).toBe(30);
    expect(parseMajorToMinor('10.', 'USD')).toBe(1_000);
  });

  it('rejects malformed or over-precise input', () => {
    for (const bad of ['', 'abc', '-1', '1.234', '1e3', '١٢']) expect(() => parseMajorToMinor(bad, 'INR')).toThrow();
  });

  it('formats with locale grouping and an explicit sign when asked', () => {
    expect(formatMinor(10_000_099, 'INR')).toBe('₹1,00,000.99');
    expect(formatMinor(123_456, 'USD')).toBe('$1,234.56');
    expect(formatMinor(-500, 'INR')).toBe('-₹5.00');
    expect(formatMinor(500, 'INR', { sign: true })).toBe('+₹5.00');
    expect(formatMinor(500, 'INR', { symbol: false })).toBe('5.00');
  });

  it('builds compact chart labels', () => {
    expect(compactMinor(150_000_00, 'USD')).toBe('$150K');
  });
});
