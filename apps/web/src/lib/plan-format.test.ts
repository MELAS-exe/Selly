import { describe, expect, it } from 'vitest';
import { formatPrice, period, periodLine, planFeatures } from './plan-format';
import type { Plan } from './vendor-types';

const pro: Plan = {
  id: 'pro',
  name: 'Pro',
  monthly_price: { amount: 2900, currency: 'USD' },
  periods: [
    { months: 1, price: { amount: 2900, currency: 'USD' }, discount_pct: 0 },
    { months: 3, price: { amount: 8265, currency: 'USD' }, discount_pct: 5 },
    { months: 12, price: { amount: 29000, currency: 'USD' }, discount_pct: 17 },
  ],
  limits: {
    products: 200,
    agent_turns_per_month: 1500,
    drafts_per_month: 100,
    voice_notes: true,
    email_alerts: true,
    powered_by_badge: false,
    embed_widget: false,
    support: 'two_working_days',
  },
};

describe('plan formatting', () => {
  it('writes prices from minor units and the currency', () => {
    expect(formatPrice({ amount: 2900, currency: 'USD' })).toBe('$29.00');
    expect(formatPrice({ amount: 8265, currency: 'USD' })).toBe('$82.65');
    expect(formatPrice({ amount: 2900, currency: 'EUR' }, 'fr-FR')).toMatch(/29,00/);
  });

  it('finds a period and describes the longer ones', () => {
    expect(period(pro, 1)?.price.amount).toBe(2900);
    expect(periodLine(pro.periods[1] as Plan['periods'][number])).toBe('3 months: $82.65 (5% off)');
    expect(periodLine(pro.periods[0] as Plan['periods'][number])).toBe('1 month: $29.00');
  });

  it('lists what a plan includes, from its limits', () => {
    const lines = planFeatures(pro);
    expect(lines).toContain('Up to 200 products');
    expect(lines).toContain('1,500 assistant replies a month');
    expect(lines).toContain('The assistant understands voice notes');
    expect(lines).toContain('Alerts in the dashboard, by push and by email');
    expect(lines).toContain('Reply within 2 working days');
    expect(lines.some((l) => l.includes('own domain'))).toBe(false);
  });

  it('mentions the badge and the planned widget only where they apply', () => {
    const starter: Plan = {
      ...pro,
      id: 'starter',
      limits: { ...pro.limits, powered_by_badge: true, voice_notes: false, email_alerts: false },
    };
    const lines = planFeatures(starter);
    expect(lines).toContain('Text messages only');
    expect(lines).toContain('Alerts in the dashboard and by push');
    expect(lines).toContain('"Powered by Selly" shown on your shop');
    const business = planFeatures({ ...pro, limits: { ...pro.limits, embed_widget: true } });
    expect(business.some((l) => l.includes('own domain'))).toBe(true);
  });
});
