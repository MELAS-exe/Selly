import { isSupportedCurrency, SUPPORTED_CURRENCIES } from '@selly/money';
import { ApiError, problemMessage } from './browser-api';
import type { Lang } from './i18n';
import type { Vendor } from './vendor-types';

/** The slug core accepts (VendorCreateRequest). */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** "Maple & Thread Co" becomes "maple-thread-co". Accents are dropped, anything else becomes a dash. */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/**
 * A contact phone number as E.164. Accepts "+1 415 555 0123" and "001 415 555 0123". A number without its country
 * code is refused: no country is assumed. Returns null when it cannot be read.
 */
export function toE164(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, '');
  let e164: string;
  if (raw.startsWith('+')) e164 = `+${digits}`;
  else if (digits.startsWith('00')) e164 = `+${digits.slice(2)}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

/** Where to go after sign-in. Only paths inside the dashboard, never another site. */
export function safeNext(next: string | null | undefined): string | null {
  if (!next) return null;
  if (!next.startsWith('/app') || next.startsWith('//') || next.includes('\\')) return null;
  // The sign-in pages themselves are not a destination.
  if (/^\/app\/(login|signup)(\/|\?|$)/.test(next)) return null;
  return next;
}

/** The currency most likely wanted for a browser locale ("en-GB" gives GBP). USD when nothing matches. */
const REGION_CURRENCY: Record<string, string> = {
  US: 'USD',
  CA: 'CAD',
  GB: 'GBP',
  AU: 'AUD',
  NZ: 'NZD',
  CH: 'CHF',
  SE: 'SEK',
  NO: 'NOK',
  DK: 'DKK',
  PL: 'PLN',
  CZ: 'CZK',
  HU: 'HUF',
  RO: 'RON',
  BG: 'BGN',
  JP: 'JPY',
  KR: 'KRW',
  SG: 'SGD',
  HK: 'HKD',
  IN: 'INR',
  AE: 'AED',
  SA: 'SAR',
  IL: 'ILS',
  MX: 'MXN',
  BR: 'BRL',
  ZA: 'ZAR',
  TH: 'THB',
  MY: 'MYR',
  PH: 'PHP',
  ID: 'IDR',
  TR: 'TRY',
  NG: 'NGN',
  KE: 'KES',
  GH: 'GHS',
  EG: 'EGP',
  MA: 'MAD',
  AT: 'EUR',
  BE: 'EUR',
  CY: 'EUR',
  DE: 'EUR',
  EE: 'EUR',
  ES: 'EUR',
  FI: 'EUR',
  FR: 'EUR',
  GR: 'EUR',
  HR: 'EUR',
  IE: 'EUR',
  IT: 'EUR',
  LT: 'EUR',
  LU: 'EUR',
  LV: 'EUR',
  MT: 'EUR',
  NL: 'EUR',
  PT: 'EUR',
  SI: 'EUR',
  SK: 'EUR',
};

export function guessCurrency(locale: string | null | undefined): string {
  const region = /^[a-z]{2,3}[-_]([A-Za-z]{2})\b/.exec(locale ?? '')?.[1]?.toUpperCase();
  const code = region ? REGION_CURRENCY[region] : undefined;
  return code && isSupportedCurrency(code) ? code : 'USD';
}

/** The shop language for a browser locale: French for fr*, English for everything else. */
export const guessLocale = (locale: string | null | undefined): string =>
  locale?.toLowerCase().startsWith('fr') ? 'fr-FR' : 'en-US';

export { SUPPORTED_CURRENCIES };

export type OnboardingStep = 'shop' | 'payouts' | 'product' | 'done';

/**
 * Where a signed-in vendor stands. An account without a shop starts at the shop step (that is a 404 from
 * GET /vendors/me, handled by the wizard). A suspended plan is handled by the dashboard, not by the wizard.
 */
export function stepFor(vendor: Pick<Vendor, 'live' | 'live_blockers'>): OnboardingStep {
  if (vendor.live_blockers.includes('subscription_suspended')) return 'done';
  return vendor.live_blockers.includes('payouts_missing') ? 'payouts' : 'done';
}

/** A sentence for the vendor. Core's own explanation is kept for validation errors, where it names the field. */
export function describeError(err: unknown, lang: Lang = 'en'): string {
  if (err instanceof ApiError) {
    const { code, detail } = err.problem;
    if (code === 'VALIDATION_FAILED' && detail) return detail;
    switch (code) {
      case 'UNAUTHORIZED':
        return lang === 'fr'
          ? 'Votre session est terminée. Reconnectez-vous.'
          : 'Your session has ended. Please sign in again.';
      case 'STEP_UP_REQUIRED':
        return lang === 'fr'
          ? 'Confirmez d’abord votre mot de passe.'
          : 'Confirm your password first.';
      case 'TRIAL_ALREADY_USED':
        return lang === 'fr'
          ? 'Vous avez déjà utilisé votre essai gratuit. Choisissez une formule depuis le tableau de bord.'
          : 'You have already used your free trial. You can choose a plan from the dashboard.';
      case 'INTERNAL':
        return lang === 'fr'
          ? 'Un problème est survenu de notre côté. Réessayez dans un instant.'
          : 'Something went wrong on our side. Try again in a moment.';
      default:
        return problemMessage(err.problem, lang);
    }
  }
  return lang === 'fr'
    ? 'Une erreur s’est produite. Réessayez.'
    : 'Something went wrong. Please try again.';
}
