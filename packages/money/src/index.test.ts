import { describe, expect, it } from 'vitest';
import { applyBps, currencyExponent, formatMoney, sumMoney, toDecimal, toMinor } from './index';

describe('money', () => {
  it('knows decimals', () => {
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(() => currencyExponent('KWD')).toThrow();
  });
  it('parses decimals exactly', () => {
    expect(toMinor('12.50', 'USD')).toBe(1250);
    expect(toMinor('12.5', 'EUR')).toBe(1250);
    expect(toMinor('1250', 'JPY')).toBe(1250);
    expect(() => toMinor('1.234', 'USD')).toThrow();
    expect(() => toMinor('1.5', 'JPY')).toThrow();
    expect(() => toMinor('-1', 'USD')).toThrow();
    expect(() => toMinor('1e3', 'USD')).toThrow();
  });
  it('prints decimals', () => {
    expect(toDecimal(1250, 'USD')).toBe('12.50');
    expect(toDecimal(5, 'USD')).toBe('0.05');
    expect(toDecimal(1250, 'JPY')).toBe('1250');
  });
  it('formats', () => {
    expect(formatMoney(1250, 'USD')).toBe('$12.50');
    expect(formatMoney(1250, 'JPY', 'ja-JP')).toContain('1,250');
  });
  it('computes a fee in basis points, half up', () => {
    expect(applyBps(1000, 250)).toBe(25);
    expect(applyBps(10, 250)).toBe(0);
    expect(applyBps(30, 250)).toBe(1);
    expect(applyBps(999, 0)).toBe(0);
  });
  it('sums one currency only', () => {
    expect(
      sumMoney([
        { amount: 1, currency: 'USD' },
        { amount: 2, currency: 'USD' },
      ]).amount,
    ).toBe(3);
    expect(() =>
      sumMoney([
        { amount: 1, currency: 'USD' },
        { amount: 2, currency: 'EUR' },
      ]),
    ).toThrow();
  });
});
