import { formatMoney as formatMinor } from '@selly/money';
import type { Lang } from './i18n';
import type { Availability, Money, Options } from './types';

const LOCALES: Record<Lang, string> = { fr: 'fr-FR', en: 'en-US' };

/** An amount in minor units and its ISO 4217 currency, in the reader's language ("$12.50", "12,50 €"). */
export function formatMoney(m: Money, lang: Lang = 'en'): string {
  return formatMinor(m.amount, m.currency, LOCALES[lang]);
}

/** Money in a shop's language. The currency is always passed in: there is no default one. */
export const moneyIn = (lang: Lang) => ({
  money: (amount: number, currency: string) => formatMinor(amount, currency, LOCALES[lang]),
});

const availabilityFr: Record<Availability, string> = {
  in_stock: 'Disponible',
  low: 'Plus que quelques pièces',
  out_of_stock: 'Épuisé',
};
const availabilityEn: Record<Availability, string> = {
  in_stock: 'In stock',
  low: 'Only a few left',
  out_of_stock: 'Sold out',
};
/** The availability in the shop's language. */
export const availabilityIn = (lang: Lang) => (lang === 'en' ? availabilityEn : availabilityFr);

const optionNames: Record<Lang, Record<string, string>> = {
  fr: { size: 'Taille', color: 'Couleur' },
  en: { size: 'Size', color: 'Colour' },
};
export const optionName = (key: string, lang: Lang = 'en') => optionNames[lang][key] ?? key;

/** { size: "42", color: "black" } to "Size 42, black" ("Taille 42, black" in French). */
export function formatOptions(options: Options, lang: Lang = 'en'): string {
  return Object.entries(options)
    .map(([k, v]) => (k === 'size' ? `${optionName(k, lang)} ${v}` : v))
    .join(', ');
}

/**
 * A phone number as people type it, to E.164. It must carry its country code ("+1 555 123 4567" or
 * "00 44 20 7946 0958"): no country is assumed. Returns null when the result is not a plausible number.
 */
export function toE164(input: string): string | null {
  let d = input.replace(/[^\d+]/g, '');
  if (d.startsWith('00')) d = `+${d.slice(2)}`;
  return /^\+[1-9]\d{7,14}$/.test(d) ? d : null;
}

/** A "Message the shop" deep link built from an E.164 number (wa.me takes the digits only). */
export function messageLink(e164: string | null | undefined): string | null {
  if (!e164 || !/^\+[1-9]\d{7,14}$/.test(e164)) return null;
  return `https://wa.me/${e164.slice(1)}`;
}
