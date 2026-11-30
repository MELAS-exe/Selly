import { formatMoney } from '@selly/money';
import type { PublicPlan, PublicPlanPeriod } from './types';

// Display helpers for the public pricing page. Prices are minor units plus a currency (GET /api/v1/plans).

const number = new Intl.NumberFormat('en-US');

export const planPrice = (m: { amount: number; currency: string }) =>
  formatMoney(m.amount, m.currency, 'en-US');

export const monthlyPeriod = (plan: PublicPlan) => plan.periods.find((p) => p.months === 1);

const SUPPORT: Record<PublicPlan['limits']['support'], string> = {
  help_pages: 'Help pages',
  two_working_days: 'Reply within 2 working days',
  one_working_day: 'Reply within 1 working day',
};

/** What a plan includes, in the order a vendor compares them. Every line is a plain sentence. */
export function planFeatures(plan: PublicPlan): string[] {
  const l = plan.limits;
  const out = [
    `Up to ${number.format(l.products)} products`,
    'Unlimited orders and payments',
    `${number.format(l.agent_turns_per_month)} assistant replies a month`,
    `${number.format(l.drafts_per_month)} photo-to-product drafts a month`,
    l.voice_notes ? 'The assistant understands voice notes' : 'Text messages only',
    l.email_alerts
      ? 'Alerts in the dashboard, by push and by email'
      : 'Alerts in the dashboard and by push',
    l.powered_by_badge ? '"Powered by Selly" shown on your shop' : 'No "Powered by Selly" badge',
    SUPPORT[l.support],
  ];
  if (l.embed_widget) out.push('Chat on your own domain (planned after launch)');
  return out;
}

/** "3 months: $25.65 (5% off)" under the monthly price. */
export function periodLine(p: PublicPlanPeriod): string {
  const off = p.discount_pct > 0 ? ` (${p.discount_pct}% off)` : '';
  return `${p.months} ${p.months === 1 ? 'month' : 'months'}: ${planPrice(p.price)}${off}`;
}
