// Money arithmetic. Amounts are integer minor units (cents) plus an ISO 4217 currency. Floating point is never used
// to hold or add money. Currencies with three decimals are left out: Stripe rounds them to two.

/** Currencies Selly sells in. Zero-decimal ones are listed in ZERO_DECIMAL. */
export const SUPPORTED_CURRENCIES = [
  'USD',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'NZD',
  'CHF',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'RON',
  'BGN',
  'JPY',
  'KRW',
  'SGD',
  'HKD',
  'INR',
  'AED',
  'SAR',
  'ILS',
  'MXN',
  'BRL',
  'ZAR',
  'THB',
  'MYR',
  'PHP',
  'IDR',
  'TRY',
  'NGN',
  'KES',
  'GHS',
  'EGP',
  'MAD',
  'XOF',
  'XAF',
] as const;
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'XOF', 'XAF']);

export const isSupportedCurrency = (code: string): code is CurrencyCode =>
  (SUPPORTED_CURRENCIES as readonly string[]).includes(code);

/** Number of decimals of a currency's major unit: 0 for JPY, 2 for USD. */
export function currencyExponent(code: string): 0 | 2 {
  if (!isSupportedCurrency(code)) throw new Error(`unsupported currency ${code}`);
  return ZERO_DECIMAL.has(code) ? 0 : 2;
}

/** "12.50" in USD is 1250. Rejects more decimals than the currency has, and anything not a plain decimal. */
export function toMinor(decimal: string, code: string): number {
  const exp = currencyExponent(code);
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(decimal.trim());
  if (!m) throw new Error('not a decimal amount');
  const frac = m[2] ?? '';
  if (frac.length > exp) throw new Error(`${code} has ${exp} decimals`);
  return Number(BigInt(m[1] as string) * 10n ** BigInt(exp) + BigInt(frac.padEnd(exp, '0') || '0'));
}

/** Exact major-unit string for an amount: 1250 USD is "12.50". */
export function toDecimal(amount: number, code: string): string {
  const exp = currencyExponent(code);
  if (exp === 0) return String(amount);
  const s = String(Math.abs(amount)).padStart(3, '0');
  return `${amount < 0 ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** "$12.50", "12,50 €", "¥1,250", by the reader's locale. For display only. */
export function formatMoney(amount: number, code: string, locale = 'en-US'): string {
  const exp = currencyExponent(code);
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(Number(toDecimal(amount, code)));
}

/** A share in basis points of an amount (the platform fee), rounded half up. 250 bps of 1000 is 25. */
export function applyBps(amount: number, bps: number): number {
  if (!Number.isInteger(amount) || amount < 0)
    throw new Error('amount must be a non-negative integer');
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error('bps must be 0..10000');
  return Number((BigInt(amount) * BigInt(bps) + 5_000n) / 10_000n);
}

/** Sum of amounts that all share one currency. */
export function sumMoney(items: { amount: number; currency: string }[]): {
  amount: number;
  currency: string;
} {
  const first = items[0];
  if (!first) throw new Error('nothing to sum');
  let total = 0;
  for (const i of items) {
    if (i.currency !== first.currency) throw new Error('mixed currencies');
    total += i.amount;
  }
  return { amount: total, currency: first.currency };
}
