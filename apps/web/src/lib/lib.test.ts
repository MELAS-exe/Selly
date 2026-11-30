import { describe, expect, it } from 'vitest';
import {
  addLine,
  type CartLine,
  countItems,
  MAX_QTY,
  readCart,
  setQuantity,
  writeCart,
} from './cart';
import { availabilityIn, formatMoney, formatOptions, messageLink, moneyIn, toE164 } from './format';

const line = (id: string, quantity = 1): CartLine => ({
  variant_id: id,
  product_slug: 'white-sneakers',
  title: 'White sneakers',
  options: { size: '42' },
  unit_price: { amount: 2000, currency: 'USD' },
  quantity,
});

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

describe('cart', () => {
  it('merges the same variant instead of adding a second line', () => {
    const lines = addLine(addLine([], line('a', 1)), line('a', 2));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.quantity).toBe(3);
  });

  it('caps the quantity at the contract maximum', () => {
    expect(addLine([line('a', 49)], line('a', 5))[0]?.quantity).toBe(MAX_QTY);
    expect(setQuantity([line('a')], 'a', 99)[0]?.quantity).toBe(MAX_QTY);
  });

  it('removes a line when its quantity drops to zero', () => {
    expect(setQuantity([line('a'), line('b')], 'a', 0).map((l) => l.variant_id)).toEqual(['b']);
  });

  it('counts items across lines', () => {
    expect(countItems([line('a', 2), line('b', 3)])).toBe(5);
  });

  it('round-trips through storage, per shop', () => {
    const s = new MemoryStorage();
    writeCart('my-shop', [line('a', 2)], s);
    expect(readCart('my-shop', s)).toEqual([line('a', 2)]);
    expect(readCart('other', s)).toEqual([]);
  });

  it('drops malformed stored data instead of trusting it', () => {
    const s = new MemoryStorage();
    s.setItem('selly:cart:my-shop', '{not json');
    expect(readCart('my-shop', s)).toEqual([]);
    s.setItem('selly:cart:my-shop', JSON.stringify([line('a'), { variant_id: 'x', quantity: -2 }]));
    expect(readCart('my-shop', s)).toEqual([line('a')]);
  });
});

describe('format', () => {
  // ICU versions differ on which space they use; only the shape matters here.
  const plain = (s: string) => s.replace(/\s/g, ' ');

  it('formats minor units in the amount’s own currency', () => {
    expect(formatMoney({ amount: 1250, currency: 'USD' })).toBe('$12.50');
    expect(formatMoney({ amount: 1250, currency: 'JPY' })).toMatch(/1,250/);
    expect(plain(formatMoney({ amount: 1250, currency: 'EUR' }, 'fr'))).toBe('12,50 €');
  });

  it('formats through the shop language, with the currency always given', () => {
    expect(moneyIn('en').money(999, 'GBP')).toBe('£9.99');
    expect(plain(moneyIn('fr').money(999, 'EUR'))).toBe('9,99 €');
  });

  it('describes variant options in plain words', () => {
    expect(formatOptions({ size: '42', color: 'black' })).toBe('Size 42, black');
    expect(formatOptions({ size: '42', color: 'noir' }, 'fr')).toBe('Taille 42, noir');
  });

  it('words availability in both languages', () => {
    expect(availabilityIn('en').in_stock).toBe('In stock');
    expect(availabilityIn('fr').out_of_stock).toBe('Épuisé');
  });

  it.each([
    ['+1 555 123 4567', '+15551234567'],
    ['+33 6 12 34 56 78', '+33612345678'],
    ['0044 20 7946 0958', '+442079460958'],
    ['+221 77 123 45 67', '+221771234567'],
  ])('normalises %s to %s', (input, expected) => {
    expect(toE164(input)).toBe(expected);
  });

  it('rejects text that is not an international phone number', () => {
    expect(toE164('abc')).toBeNull();
    expect(toE164('123')).toBeNull();
    // No country is assumed: a national number without its code is not accepted.
    expect(toE164('0612345678')).toBeNull();
  });

  it('builds a message link from an E.164 number only', () => {
    expect(messageLink('+15551234567')).toBe('https://wa.me/15551234567');
    expect(messageLink('555 1234')).toBeNull();
    expect(messageLink(null)).toBeNull();
  });
});
