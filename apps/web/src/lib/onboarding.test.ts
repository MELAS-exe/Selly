import { describe, expect, it } from 'vitest';
import { ApiError } from './browser-api';
import {
  describeError,
  guessCurrency,
  guessLocale,
  SLUG_PATTERN,
  safeNext,
  slugify,
  stepFor,
  toE164,
} from './onboarding';

describe('slugify', () => {
  it('turns a shop name into an address core accepts', () => {
    expect(slugify('Maple Thread')).toBe('maple-thread');
    expect(slugify('  Boutique Fatou & Fils !! ')).toBe('boutique-fatou-fils');
    expect(slugify('Café Élégance')).toBe('cafe-elegance');
  });

  it('never ends with a dash after cutting to 40 characters', () => {
    const slug = slugify(`${'a'.repeat(39)} b`);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('gives something core accepts, or nothing', () => {
    expect(SLUG_PATTERN.test(slugify('Maple Thread'))).toBe(true);
    expect(SLUG_PATTERN.test(slugify('A'))).toBe(false);
    expect(slugify('***')).toBe('');
  });
});

describe('toE164', () => {
  it('reads the ways people write an international number', () => {
    expect(toE164('+1 (415) 555-0123')).toBe('+14155550123');
    expect(toE164('001 415 555 0123')).toBe('+14155550123');
    expect(toE164('+33 6 12 34 56 78')).toBe('+33612345678');
  });

  it('assumes no country: a number without its code is refused', () => {
    expect(toE164('415 555 0123')).toBeNull();
    expect(toE164('0612345678')).toBeNull();
  });

  it('refuses what it cannot read', () => {
    expect(toE164('')).toBeNull();
    expect(toE164('+12345')).toBeNull();
    expect(toE164('+0123456789')).toBeNull();
    expect(toE164('hello')).toBeNull();
  });
});

describe('safeNext', () => {
  it('only goes to pages of the dashboard', () => {
    expect(safeNext('/app/onboarding')).toBe('/app/onboarding');
    expect(safeNext('/app/orders/42')).toBe('/app/orders/42');
    expect(safeNext('/app')).toBe('/app');
    expect(safeNext('https://evil.example')).toBeNull();
    expect(safeNext('//evil.example/app')).toBeNull();
    expect(safeNext('/pricing')).toBeNull();
    expect(safeNext('/app\\..\\evil')).toBeNull();
    expect(safeNext(undefined)).toBeNull();
  });

  it('never bounces back to a sign-in page', () => {
    expect(safeNext('/app/login')).toBeNull();
    expect(safeNext('/app/signup?x=1')).toBeNull();
  });
});

describe('guessCurrency and guessLocale', () => {
  it('reads the region of a browser locale', () => {
    expect(guessCurrency('en-GB')).toBe('GBP');
    expect(guessCurrency('fr-FR')).toBe('EUR');
    expect(guessCurrency('de-CH')).toBe('CHF');
    expect(guessCurrency('ja-JP')).toBe('JPY');
  });

  it('falls back to USD', () => {
    expect(guessCurrency('en')).toBe('USD');
    expect(guessCurrency('en-ZZ')).toBe('USD');
    expect(guessCurrency(undefined)).toBe('USD');
  });

  it('speaks French for French locales only', () => {
    expect(guessLocale('fr-CA')).toBe('fr-FR');
    expect(guessLocale('en-AU')).toBe('en-US');
    expect(guessLocale(undefined)).toBe('en-US');
  });
});

describe('stepFor', () => {
  it('shows the first thing still missing', () => {
    expect(stepFor({ live: true, live_blockers: [] })).toBe('done');
    expect(stepFor({ live: true, live_blockers: ['payouts_missing'] })).toBe('payouts');
    expect(stepFor({ live: false, live_blockers: ['subscription_required'] })).toBe('done');
    // Trial over: the dashboard, not the wizard, handles it.
    expect(stepFor({ live: false, live_blockers: ['subscription_suspended'] })).toBe('done');
  });
});

describe('describeError', () => {
  const problem = (code: string, detail?: string) =>
    new ApiError({
      type: 'about:blank',
      title: 'x',
      status: 422,
      code,
      ...(detail ? { detail } : {}),
    });

  it('uses core’s own words for a validation error', () => {
    expect(describeError(problem('VALIDATION_FAILED', 'The slug "maple" is already used.'))).toBe(
      'The slug "maple" is already used.',
    );
  });

  it('explains the sign-in codes in plain English', () => {
    expect(describeError(problem('INVALID_CREDENTIALS'))).toBe('Incorrect email or password.');
    expect(describeError(problem('EMAIL_TAKEN'))).toMatch(/already exists/);
    expect(describeError(problem('RESET_TOKEN_INVALID'))).toMatch(/expired/);
    expect(describeError(problem('RATE_LIMITED'))).toMatch(/Too many attempts/);
    expect(describeError(problem('STEP_UP_REQUIRED'))).toMatch(/password/);
  });

  it('speaks French when asked', () => {
    expect(describeError(problem('INVALID_CREDENTIALS'), 'fr')).toBe(
      'E-mail ou mot de passe incorrect.',
    );
  });

  it('does not leak an unknown error', () => {
    expect(describeError(problem('SOMETHING_NEW', 'internal detail'))).toBe(
      'Something went wrong. Try again.',
    );
    expect(describeError(new Error('boom'))).toBe('Something went wrong. Please try again.');
  });
});
