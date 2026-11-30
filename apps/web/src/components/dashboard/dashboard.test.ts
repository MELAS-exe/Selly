import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/browser-api';
import { demoRequest } from './demo';
import {
  daysUntil,
  fmtMoney,
  fmtShort,
  fmtWhen,
  itemsLine,
  orderBadge,
  setDashboardLang,
} from './format';
import type {
  Page,
  SubscriptionPayment,
  SubscriptionView,
  Vendor,
  VendorOrder,
  VendorProduct,
} from './types';

describe('labels', () => {
  it('puts a refund to make before the order status', () => {
    expect(orderBadge({ status: 'paid', attention: null })).toEqual({
      tone: 'paid',
      label: 'Paid · to ship',
    });
    expect(orderBadge({ status: 'paid', attention: 'paid_twice' }).tone).toBe('alert');
    expect(orderBadge({ status: 'expired', attention: 'paid_without_stock' }).label).toBe(
      'Paid without stock',
    );
  });

  it('writes amounts, dates and items in English by default', () => {
    expect(fmtShort(85_000)).toBe('85k');
    expect(fmtShort(1_250_000)).toBe('1.3M');
    const now = new Date('2026-11-18T12:00:00Z');
    expect(fmtWhen('2026-11-18T09:18:00Z', now)).toMatch(/^Today, /);
    expect(fmtWhen('2026-11-17T17:36:00Z', now)).toMatch(/^Yesterday, /);
    expect(daysUntil('2026-11-30T12:00:00Z', now)).toBe(12);
    const item = {
      title: 'Sweater',
      options: { size: 'M' },
      quantity: 2,
      unit_price: { amount: 8900, currency: 'USD' },
    };
    expect(itemsLine({ items: [item] })).toBe('Sweater · Size M × 2');
    expect(itemsLine({ items: [item, item, item] })).toBe('Sweater · Size M × 2 + 2 more');
  });

  it('formats money from minor units and the shop’s currency, never as a float', () => {
    expect(fmtMoney({ amount: 2450, currency: 'USD' })).toBe('$24.50');
    expect(fmtMoney({ amount: 1500, currency: 'JPY' })).toMatch(/1,500/);
    expect(fmtMoney({ amount: 1, currency: 'EUR' })).toMatch(/0\.01/);
  });

  it('speaks French when the shop’s locale is French', () => {
    setDashboardLang('fr', 'fr-FR');
    try {
      expect(orderBadge({ status: 'paid', attention: null }).label).toBe('Payée · à expédier');
      expect(fmtMoney({ amount: 2450, currency: 'EUR' })).toMatch(/24,50/);
    } finally {
      setDashboardLang('en');
    }
  });
});
describe('demo shop', () => {
  it('is an English shop in US dollars', async () => {
    const v = await demoRequest<Vendor>('/vendors/me');
    expect(v.currency).toBe('USD');
    expect(v.locale).toBe('en-US');
    const { data } = await demoRequest<Page<VendorProduct>>('/inventory');
    expect(data.every((p) => p.price.currency === 'USD' && Number.isInteger(p.price.amount))).toBe(
      true,
    );
  });

  it('ships a paid order, and refuses to ship one that is not paid', async () => {
    const paid = await demoRequest<Page<VendorOrder>>('/orders?status=paid');
    const order = paid.data[0] as VendorOrder;
    const done = await demoRequest<VendorOrder>(`/orders/${order.id}/fulfill`, {
      method: 'PATCH',
      body: {},
    });
    expect(done.status).toBe('fulfilled');
    await expect(
      demoRequest(`/orders/${order.id}/fulfill`, { method: 'PATCH', body: {} }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('never takes stock below what pending orders hold', async () => {
    const { data } = await demoRequest<Page<VendorProduct>>('/inventory');
    const v = data.flatMap((p) => p.variants).find((x) => x.reserved > 0);
    if (!v) throw new Error('no reserved variant in the demo');
    await expect(
      demoRequest(`/inventory/variants/${v.id}/adjustments`, {
        method: 'POST',
        body: { set_to: v.reserved - 1, reason: 'adjustment' },
      }),
    ).rejects.toMatchObject({ problem: { code: 'VALIDATION_FAILED' } });
  });

  it('keeps settings merged one level deep, like core', async () => {
    await demoRequest('/vendors/me', {
      method: 'PATCH',
      body: { settings: { agent: { enabled: false, tone: 'formal' } } },
    });
    const v = await demoRequest<Vendor>('/vendors/me');
    expect(v.settings.agent).toMatchObject({ enabled: false, tone: 'formal' });
    expect(v.settings.alerts.web_push).toBe(true);
  });

  it('shows a Stripe subscription with its invoices, and subscribes through a checkout URL', async () => {
    const v = await demoRequest<SubscriptionView>('/vendors/me/subscription');
    expect(v.subscription).toMatchObject({
      managed: true,
      billing_months: 1,
      cancel_at_period_end: false,
    });
    expect(v.actions).toEqual(['manage']);
    const before = await demoRequest<Page<SubscriptionPayment>>(
      '/vendors/me/subscription/payments',
    );
    expect(before.data[0]).toMatchObject({
      status: 'paid',
      list_price: { amount: 2900, currency: 'USD' },
      invoice_url: expect.stringMatching(/^https:/),
      invoice_pdf: expect.stringMatching(/^https:/),
    });

    const res = await demoRequest<{ checkout_url: string }>('/vendors/me/subscription/checkout', {
      method: 'POST',
      body: { plan_id: 'business', months: 3 },
    });
    expect(Object.keys(res)).toEqual(['checkout_url']);
    const after = await demoRequest<Page<SubscriptionPayment>>('/vendors/me/subscription/payments');
    expect(after.data).toHaveLength(before.data.length + 1);
    expect(after.data[0]).toMatchObject({ plan_id: 'business', months: 3 });
    await expect(
      demoRequest('/vendors/me/subscription/checkout', {
        method: 'POST',
        body: { plan_id: 'gold', months: 1 },
      }),
    ).rejects.toMatchObject({ problem: { code: 'VALIDATION_FAILED' } });
    expect(
      await demoRequest<{ url: string }>('/vendors/me/subscription/portal', { method: 'POST' }),
    ).toHaveProperty('url');
  });
  it('answers the chart with one point a day, today last', async () => {
    const m = await demoRequest<{ series: { date: string }[] }>(
      '/vendors/dashboard/metrics?period=7d',
    );
    expect(m.series).toHaveLength(7);
    expect(m.series.at(-1)?.date).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe('error messages', () => {
  it('shows core’s own explanation for a validation error', async () => {
    const { errorText } = await import('./data');
    const detail = 'The price must be positive.';
    expect(
      errorText(
        new ApiError({
          type: 'about:blank',
          title: 'x',
          status: 422,
          code: 'VALIDATION_FAILED',
          detail,
        }),
      ),
    ).toBe(detail);
    expect(
      errorText(
        new ApiError({ type: 'about:blank', title: 'x', status: 429, code: 'RATE_LIMITED' }),
      ),
    ).toBe('Too many requests. Try again in a moment.');
  });

  it('asks for the password when a sensitive change needs a recent check', async () => {
    const { errorText } = await import('./data');
    expect(
      errorText(
        new ApiError({ type: 'about:blank', title: 'x', status: 403, code: 'STEP_UP_REQUIRED' }),
      ),
    ).toMatch(/password/);
  });
});
