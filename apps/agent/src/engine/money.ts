// Money in text: how the agent writes an amount (formatMoney of @selly/money) and how it reads the amounts
// a reply or a customer wrote. All arithmetic is on integer minor units; no floating point holds money.

import { currencyExponent, formatMoney, SUPPORTED_CURRENCIES } from '@selly/money';

/** Decimals of a currency's major unit; 2 for a code @selly/money does not know. */
export function exponentOf(currency: string): number {
  try {
    return currencyExponent(currency);
  } catch {
    return 2;
  }
}

/** « $150.00 », « 150,00 € », by the shop's locale. A code Stripe does not sell in falls back to « 15000 CODE ». */
export function formatAmount(m: { amount: number; currency: string }, locale = 'en-US'): string {
  try {
    return formatMoney(m.amount, m.currency, locale);
  } catch {
    return `${m.amount} ${m.currency}`;
  }
}

/** « 1,234.50 », « 1.234,50 », « 12,5 », « 1 500 » to minor units, with `exp` decimals. Null when not an amount. */
export function parseMinor(num: string, exp: number): number | null {
  const s = num.replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const lastSep = s.search(/[.,][^.,]*$/);
  const tail = lastSep >= 0 ? s.slice(lastSep + 1) : '';
  // One or two digits after the last separator are decimals; three are a thousands group.
  const hasDecimals = exp > 0 && tail.length >= 1 && tail.length <= exp;
  const whole = (hasDecimals ? s.slice(0, lastSep) : s).replace(/[.,]/g, '');
  const frac = hasDecimals ? tail.padEnd(exp, '0') : '0'.repeat(exp);
  const n = Number(whole + frac);
  return Number.isSafeInteger(n) ? n : null;
}

const NUM = String.raw`(?:\d{1,3}(?:[.,\s]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)`;
const SYMBOL = String.raw`(?:US\$|CA\$|A\$|R\$|[$€£¥₹₩₪])`;
const CODE = `(?:${SUPPORTED_CURRENCIES.join('|')})`;
const WORD = String.raw`(?:dollars?|d[oó]lares?|euros?|pounds?|libras?|reais|yen|francs?)`;
/**
 * An amount with its currency, before it (« $12.50 », « USD 12.50 ») or after it (« 12,50 € », « 12.50 USD »).
 * Groups: 1 code before, 2 number before, 3 number after, 4 code after.
 */
const MENTION = String.raw`(?:(?<![A-Za-z0-9])(?:${SYMBOL}|(${CODE}))\s?(${NUM})|(${NUM})\s?(?:${SYMBOL}(?!\s?\d)|(${CODE})(?![A-Za-z])|${WORD}(?![A-Za-z])))`;

export interface MoneyMention {
  /** Minor units. */
  amount: number;
  /** The code when the amount was written with one (« 12.50 EUR »). */
  currency?: string;
}

function toMention(m: RegExpMatchArray, shopCurrency: string): MoneyMention | null {
  const code = m[1] ?? m[4];
  const amount = parseMinor(m[2] ?? m[3] ?? '', exponentOf(code ?? shopCurrency));
  return amount === null ? null : { amount, ...(code ? { currency: code } : {}) };
}

/** Amounts written with a currency sign, a code or a currency word. `shopCurrency` sets the decimals of bare signs. */
export function mentionsIn(text: string, shopCurrency: string): MoneyMention[] {
  const out: MoneyMention[] = [];
  for (const m of text.matchAll(new RegExp(MENTION, 'gu'))) {
    const x = toMention(m, shopCurrency);
    if (x) out.push(x);
  }
  return out;
}

/** The amounts a reply calls a total (« Total: $200.00 », « le total est de 20,00 € »). */
export function totalsIn(text: string, shopCurrency: string): number[] {
  const re = new RegExp(String.raw`\btotal\b[^.!?\n\d]{0,60}?` + MENTION, 'giu');
  const out: number[] = [];
  for (const m of text.matchAll(re)) {
    const x = toMention(m, shopCurrency);
    if (x) out.push(x.amount);
  }
  return out;
}

/** Every number a person wrote, read as a major-unit amount in minor units (« 100 » is 10000 cents in USD). */
export function numbersIn(text: string, shopCurrency: string): number[] {
  const exp = exponentOf(shopCurrency);
  const out: number[] = [];
  for (const m of text.matchAll(new RegExp(NUM, 'gu'))) {
    const n = parseMinor(m[0], exp);
    if (n !== null) out.push(n);
  }
  return out;
}

/** Adds `display` (« $150.00 ») next to every `{amount, currency}` in a tool result, so the model copies it. */
export function withDisplay<T>(value: T, locale: string): T {
  if (Array.isArray(value)) return value.map((v) => withDisplay(v, locale)) as T;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = withDisplay(v, locale);
    if (
      Number.isInteger(o.amount) &&
      typeof o.currency === 'string' &&
      /^[A-Z]{3}$/.test(o.currency) &&
      !('display' in o)
    )
      out.display = formatAmount({ amount: o.amount as number, currency: o.currency }, locale);
    return out as T;
  }
  return value;
}
