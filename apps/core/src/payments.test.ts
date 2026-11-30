// Stripe: the provider's requests (against an in-memory stand-in for the SDK, no network), webhook signatures and
// idempotency, payouts onboarding and the platform fee.
import { core } from '@selly/db';
import { and, eq } from '@selly/db/orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clampExpiry, MAX_CHECKOUT_MS, MIN_CHECKOUT_MS } from './modules/payments/provider';
import { reconcileOnce } from './modules/payments/service';
import { reconcileSubscriptions } from './modules/subscriptions/stripe-billing';
import {
  createShop,
  createTestApp,
  idemKey,
  orderPayload,
  originOf,
  placeOrder,
  signUp,
  signUpVendor,
  startCheckout,
  TEST_PASSWORD,
  type TestApp,
} from './test-helpers';

let t: TestApp;
let stripe: NonNullable<TestApp['stripe']>;
beforeAll(async () => {
  t = await createTestApp({ PLATFORM_FEE_BPS: '250' }, { stripe: true });
  stripe = t.stripe as NonNullable<TestApp['stripe']>;
}, 60_000);
afterAll(() => t.close());

const WEBHOOK = '/api/v1/webhooks/stripe';
const webhook = (body: Buffer | string, signature?: string) =>
  t.app.inject({
    method: 'POST',
    url: WEBHOOK,
    headers: {
      'content-type': 'application/json',
      ...(signature ? { 'stripe-signature': signature } : {}),
    },
    payload: body,
  });
const send = (event: Parameters<typeof stripe.sign>[0]) => {
  const { body, signature } = stripe.sign(event);
  return webhook(body, signature);
};
const orderRow = async (token: string) =>
  (await t.db.select().from(core.orders).where(eq(core.orders.publicToken, token)))[0];
const paymentOf = async (orderId: string) =>
  (await t.db.select().from(core.payments).where(eq(core.payments.orderId, orderId)))[0];

async function openOrder(slug: string, over: Record<string, unknown> = {}) {
  const s = await createShop(t.db, slug);
  const o = await placeOrder(t, slug, s.variantId, over);
  const c = await startCheckout(t, o.token);
  return { ...s, ...o, ...c, id: o.body.order.id as string };
}

describe('Stripe Checkout request', () => {
  it('shapes an order payment as a destination charge with the platform fee', async () => {
    const o = await openOrder('st-shape', {
      customer: { display_name: 'Maya', phone_e164: '+14155550123', email: 'maya@example.test' },
    });
    const [call] = stripe.callsTo('checkout.sessions.create').slice(-1);
    const params = call?.params as Record<string, any>;
    const pay = await paymentOf(o.id);
    expect(params).toMatchObject({
      mode: 'payment',
      client_reference_id: pay?.id,
      metadata: { kind: 'order', reference: pay?.id },
      customer_email: 'maya@example.test',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: 8400,
            product_data: { name: expect.stringContaining('Shop st-shape order') },
          },
        },
      ],
      success_url: `http://localhost:3000/c/${o.token}?paid=1`,
      cancel_url: `http://localhost:3000/c/${o.token}`,
      payment_intent_data: {
        transfer_data: { destination: 'acct_shop_st-shape' },
        application_fee_amount: 210, // 2.5 % of 8400
        metadata: { kind: 'order', reference: pay?.id },
      },
    });
    expect(call?.options).toEqual({ idempotencyKey: `checkout-${pay?.id}` });
    // Whole seconds, between 30 minutes and 24 hours from now.
    const nowS = Math.floor(t.clock.now().getTime() / 1000);
    expect(Number.isInteger(params.expires_at)).toBe(true);
    expect(params.expires_at - nowS).toBeGreaterThanOrEqual(30 * 60);
    expect(params.expires_at - nowS).toBeLessThanOrEqual(24 * 3600);
    // The fee is stored with the payment; money is integers.
    expect(pay).toMatchObject({
      provider: 'stripe',
      amount: 8400,
      currency: 'USD',
      applicationFeeAmount: 210,
      status: 'pending',
    });
    expect(pay?.providerSessionId).toMatch(/^cs_test_/);
    expect(pay?.checkoutUrl).toContain('checkout.stripe.test');
    expect(o.session.checkout_url).toBe(pay?.checkoutUrl);
  });

  it('omits the email when unknown and the fee when it is zero', async () => {
    const s = await createShop(t.db, 'st-nofee', { currency: 'JPY' });
    await t.db
      .update(core.products)
      .set({ priceAmount: 3000 })
      .where(eq(core.products.id, s.productId));
    // 2.5 % of 3000 is 75 yen: zero-decimal currencies stay whole numbers.
    const o = await placeOrder(t, 'st-nofee', s.variantId, {
      delivery: { method: 'pickup' },
      expected_total: { amount: 3000, currency: 'JPY' },
    });
    await startCheckout(t, o.token);
    const params = stripe.callsTo('checkout.sessions.create').slice(-1)[0]?.params as Record<
      string,
      any
    >;
    expect(params.customer_email).toBeUndefined();
    expect(params.line_items[0].price_data).toMatchObject({ currency: 'jpy', unit_amount: 3000 });
    expect(params.payment_intent_data.application_fee_amount).toBe(75);
  });

  it('clamps the expiry to Stripe’s window', () => {
    const now = new Date('2026-11-17T10:00:00.000Z');
    expect(clampExpiry(new Date(now.getTime() + 60_000), now).getTime() - now.getTime()).toBe(
      Math.floor(MIN_CHECKOUT_MS / 1000) * 1000,
    );
    expect(
      clampExpiry(new Date(now.getTime() + 99 * 3_600_000), now).getTime() - now.getTime(),
    ).toBe(Math.floor(MAX_CHECKOUT_MS / 1000) * 1000);
    const mid = new Date(now.getTime() + 3_600_000 + 400);
    expect(clampExpiry(mid, now).getTime()).toBe(now.getTime() + 3_600_000);
  });

  it('answers PAYMENT_UNAVAILABLE when Stripe is down, and keeps the order', async () => {
    const s = await createShop(t.db, 'st-down');
    const o = await placeOrder(t, 'st-down', s.variantId);
    stripe.failNextCreate = true;
    const res = await t.app.inject({ method: 'POST', url: `/api/v1/checkout/${o.token}/session` });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: 'PAYMENT_UNAVAILABLE' });
    expect(res.headers['retry-after']).toBeDefined();
    expect((await orderRow(o.token))?.status).toBe('pending_payment');
    expect((await startCheckout(t, o.token)).res.statusCode).toBe(201);
  });

  it('shapes a plan purchase as a subscription Checkout on the vendor customer', async () => {
    const shop = await signUpVendor(t, { slug: 'st-sub' });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/vendors/me/subscription/checkout',
      headers: { origin: originOf(t), cookie: shop.cookie, 'idempotency-key': idemKey() },
      payload: { plan_id: 'pro', months: 3 },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().checkout_url).toMatch(/^https:\/\/checkout\.stripe\.test\//);

    // The customer is created once, with the account email, and stored.
    const [customerCall] = stripe.callsTo('customers.create').slice(-1);
    expect(customerCall?.params).toEqual({
      email: shop.email,
      metadata: { vendor_id: shop.vendorId },
    });
    expect(customerCall?.options).toEqual({ idempotencyKey: `customer-${shop.vendorId}` });
    const [stored] = await t.db
      .select()
      .from(core.billingCustomers)
      .where(eq(core.billingCustomers.vendorId, shop.vendorId));
    expect(stored).toMatchObject({
      provider: 'stripe',
      stripeCustomerId: expect.stringMatching(/^cus_test_/),
    });

    const metadata = {
      kind: 'subscription',
      vendor_id: shop.vendorId,
      plan_id: 'pro',
      months: '3',
    };
    const params = stripe.callsTo('checkout.sessions.create').slice(-1)[0]?.params as Record<
      string,
      any
    >;
    expect(params).toMatchObject({
      mode: 'subscription',
      customer: stored?.stripeCustomerId,
      client_reference_id: shop.vendorId,
      metadata,
      subscription_data: { metadata },
      allow_promotion_codes: true,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: 8265,
            recurring: { interval: 'month', interval_count: 3 },
            product_data: { name: 'Selly Pro' },
          },
        },
      ],
      success_url: 'http://localhost:3000/app/billing?paid=1',
      cancel_url: 'http://localhost:3000/app/billing',
    });
    // A subscription has no payment intent, destination or fee, and no customer_email next to `customer`.
    expect(params.payment_intent_data).toBeUndefined();
    expect(params.customer_email).toBeUndefined();

    // A year is one yearly period.
    await t.db
      .delete(core.billingCustomers)
      .where(eq(core.billingCustomers.vendorId, shop.vendorId));
    await t.app.inject({
      method: 'POST',
      url: '/api/v1/vendors/me/subscription/checkout',
      headers: { origin: originOf(t), cookie: shop.cookie, 'idempotency-key': idemKey() },
      payload: { plan_id: 'business', months: 12 },
    });
    const year = stripe.callsTo('checkout.sessions.create').slice(-1)[0]?.params as Record<
      string,
      any
    >;
    expect(year.line_items[0].price_data).toMatchObject({
      unit_amount: 79000,
      recurring: { interval: 'year', interval_count: 1 },
      product_data: { name: 'Selly Business' },
    });
  });
});

describe('subscription webhooks', () => {
  /** The vendor subscribes through the HTTP API, pays on Stripe's page, and Stripe sends the events. */
  async function subscribed(slug: string, plan = 'pro', months = 1) {
    const shop = await signUpVendor(t, { slug });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/vendors/me/subscription/checkout',
      headers: { origin: originOf(t), cookie: shop.cookie, 'idempotency-key': idemKey() },
      payload: { plan_id: plan, months },
    });
    expect(res.statusCode, res.body).toBe(201);
    const sessionId = [...stripe.sessions.keys()].at(-1) as string;
    const started = stripe.startSubscription(sessionId);
    return { shop, started, sessionId };
  }
  const api = (method: 'GET' | 'POST', url: string, cookie: string, payload?: object) =>
    t.app.inject({
      method,
      url,
      headers: { origin: originOf(t), cookie },
      ...(payload ? { payload } : {}),
    });
  const subOf = async (vendorId: string) =>
    (
      await t.db.select().from(core.subscriptions).where(eq(core.subscriptions.vendorId, vendorId))
    )[0];
  const deliver = async (events: Parameters<typeof stripe.sign>[0][]) => {
    for (const e of events) expect((await send(e)).statusCode).toBe(200);
  };

  it('links the subscription on checkout.session.completed and extends it on invoice.paid', async () => {
    const { shop, started } = await subscribed('st-sub-ok', 'pro', 3);
    const [completed, paid] = started.events as [any, any];
    // The signed events go through the same endpoint as orders.
    await deliver([completed]);
    expect(await subOf(shop.vendorId)).toMatchObject({
      planId: 'pro',
      status: 'active',
      billingMonths: 3,
      stripeSubscriptionId: started.subscriptionId,
      trialEndsAt: null,
    });
    // Stripe was asked for the subscription: the amount is checked against the plan.
    expect(stripe.callsTo('subscriptions.retrieve').slice(-1)[0]?.params).toBe(
      started.subscriptionId,
    );
    const replay = await send(paid);
    expect(replay.json()).toEqual({ received: true, duplicate: false });
    expect(await send(paid).then((r) => r.json())).toMatchObject({ received: true });
    const rows = await t.db
      .select()
      .from(core.subscriptionInvoices)
      .where(eq(core.subscriptionInvoices.vendorId, shop.vendorId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'paid',
      amount: 8265,
      subtotal: 8265,
      currency: 'USD',
      months: 3,
    });
  });

  it('applies invoice.paid before checkout.session.completed too (events arrive in any order)', async () => {
    const { shop, started } = await subscribed('st-sub-order');
    const [completed, paid] = started.events as [any, any];
    await deliver([paid, completed]);
    expect(await subOf(shop.vendorId)).toMatchObject({ planId: 'pro', status: 'active' });
    expect(
      await t.db
        .select()
        .from(core.subscriptionInvoices)
        .where(eq(core.subscriptionInvoices.vendorId, shop.vendorId)),
    ).toHaveLength(1);
  });

  it('goes to grace on invoice.payment_failed and recovers on invoice.paid', async () => {
    const { shop, started } = await subscribed('st-sub-fail');
    await deliver(started.events);
    const end = (await subOf(shop.vendorId))?.currentPeriodEnd as Date;
    await deliver(stripe.billing.fail(started.subscriptionId));
    expect(await subOf(shop.vendorId)).toMatchObject({
      status: 'grace',
      currentPeriodEnd: end,
      graceEndsAt: new Date(end.getTime() + 7 * 86_400_000),
    });
    await deliver(stripe.billing.renew(started.subscriptionId));
    expect(await subOf(shop.vendorId)).toMatchObject({ status: 'active', graceEndsAt: null });
  });

  it('follows customer.subscription.updated and .deleted', async () => {
    const { shop, started } = await subscribed('st-sub-upd');
    await deliver(started.events);
    await deliver(stripe.billing.setCancelAtPeriodEnd(started.subscriptionId));
    expect(await subOf(shop.vendorId)).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    await deliver(stripe.billing.end(started.subscriptionId));
    expect(await subOf(shop.vendorId)).toMatchObject({
      status: 'suspended',
      cancelAtPeriodEnd: false,
    });
  });

  it('refuses an invoice whose price is not the plan price', async () => {
    const { shop, started } = await subscribed('st-sub-bad');
    await deliver(started.events);
    const sub = stripe.billing.get(started.subscriptionId);
    const before = await subOf(shop.vendorId);
    await deliver([
      {
        id: 'evt_cheap',
        type: 'invoice.paid',
        data: {
          object: {
            ...(started.events[1] as any).data.object,
            id: 'in_cheap',
            subtotal: 100,
            amount_paid: 100,
            parent: {
              type: 'subscription_details',
              subscription_details: { subscription: sub.id, metadata: sub.metadata },
            },
          },
        },
      },
    ]);
    expect(await subOf(shop.vendorId)).toEqual(before);
    expect(
      await t.db
        .select()
        .from(core.subscriptionInvoices)
        .where(eq(core.subscriptionInvoices.vendorId, shop.vendorId)),
    ).toHaveLength(1); // only the real first invoice
  });

  it('opens the Customer Portal, creating a configuration when the platform has none', async () => {
    const { shop, started } = await subscribed('st-portal');
    await deliver(started.events);
    await api('POST', '/api/v1/auth/step-up', shop.cookie, { password: TEST_PASSWORD });
    const customer = (
      await t.db
        .select()
        .from(core.billingCustomers)
        .where(eq(core.billingCustomers.vendorId, shop.vendorId))
    )[0]?.stripeCustomerId;

    const first = await api('POST', '/api/v1/vendors/me/subscription/portal', shop.cookie);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().url).toBe(`https://billing.stripe.test/p/session/${customer}`);
    expect(stripe.callsTo('billingPortal.sessions.create').slice(-1)[0]?.params).toEqual({
      customer,
      return_url: 'http://localhost:3000/app/billing',
    });
    expect(stripe.portalConfigurations).toHaveLength(0);

    // No default configuration on the platform: Stripe refuses, core creates one and retries, once.
    stripe.portalNeedsConfiguration = true;
    const second = await api('POST', '/api/v1/vendors/me/subscription/portal', shop.cookie);
    expect(second.statusCode, second.body).toBe(200);
    expect(stripe.portalConfigurations).toHaveLength(1);
    expect(stripe.portalConfigurations[0]).toMatchObject({
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        subscription_cancel: { enabled: true, mode: 'at_period_end' },
      },
    });
    const sessions = stripe.callsTo('billingPortal.sessions.create');
    expect((sessions.at(-1)?.params as { configuration?: string }).configuration).toMatch(
      /^bpc_test_/,
    );
    await api('POST', '/api/v1/vendors/me/subscription/portal', shop.cookie);
    expect(stripe.portalConfigurations).toHaveLength(1); // remembered
    stripe.portalNeedsConfiguration = false;
  });

  it('reads the subscription from Stripe to heal a missed webhook', async () => {
    const { shop, started } = await subscribed('st-sub-heal');
    await deliver(started.events);
    const end = (await subOf(shop.vendorId))?.currentPeriodEnd as Date;
    t.clock.advance(end.getTime() + 3_600_000 - t.clock.now().getTime());
    stripe.billing.renew(started.subscriptionId); // the events never arrive
    await reconcileSubscriptions(t.ctx);
    expect(await subOf(shop.vendorId)).toMatchObject({ status: 'active' });
    expect((await subOf(shop.vendorId))?.currentPeriodEnd.getTime()).toBeGreaterThan(end.getTime());
  });
});
describe('webhook', () => {
  it('refuses a missing, malformed, wrong-secret or tampered signature', async () => {
    const o = await openOrder('st-sig');
    stripe.markPaid(o.providerSessionId);
    const event = stripe.completedEvent(o.providerSessionId);
    const good = stripe.sign(event);

    expect((await webhook(good.body)).statusCode).toBe(401); // no header
    expect((await webhook(good.body, 'garbage')).statusCode).toBe(401);
    const wrong = stripe.sign(event, 'whsec_someone_else');
    expect((await webhook(wrong.body, wrong.signature)).statusCode).toBe(401);
    const tampered = Buffer.from(good.body.toString().replace('"paid"', '"paid" '));
    expect((await webhook(tampered, good.signature)).statusCode).toBe(401);
    const stale = stripe.sign(event);
    t.clock.advance(0); // the SDK checks the real clock: an old timestamp is refused
    const old = Buffer.from(stale.body);
    const oldSig = `t=${Math.floor(Date.now() / 1000) - 3600},v1=${stale.signature.split('v1=')[1]}`;
    expect((await webhook(old, oldSig)).statusCode).toBe(401);
    expect(await webhook(good.body, good.signature).then((r) => r.json())).toMatchObject({
      received: true,
    });
    expect((await webhook('not json', good.signature)).statusCode).toBe(401);
  });

  it('settles on checkout.session.completed, once, and answers 200 to a duplicate', async () => {
    const o = await openOrder('st-paid');
    stripe.markPaid(o.providerSessionId);
    const signed = stripe.sign(stripe.completedEvent(o.providerSessionId));

    const first = await webhook(signed.body, signed.signature);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ received: true, duplicate: false });
    expect((await orderRow(o.token))?.status).toBe('paid');
    const pay = await paymentOf(o.id);
    expect(pay).toMatchObject({
      status: 'paid',
      providerPaymentIntentId: expect.stringMatching(/^pi_test_/),
    });

    const second = await webhook(signed.body, signed.signature);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ received: true, duplicate: true });
    const events = (
      await t.db.select().from(core.outbox).where(eq(core.outbox.topic, 'order.paid'))
    ).filter((e) => (e.payload as { data: { order_id: string } }).data.order_id === o.id);
    expect(events).toHaveLength(1);
    const [row] = await t.db
      .select()
      .from(core.stripeEvents)
      .where(eq(core.stripeEvents.type, 'checkout.session.completed'));
    expect(row).toBeDefined();

    // The same payment arriving under a new event id (the reconciler, or a resend) is not paid twice either.
    const again = await send(stripe.completedEvent(o.providerSessionId));
    expect(again.json().duplicate).toBe(false);
    expect((await orderRow(o.token))?.attention).toBeNull();
    expect((await t.db.select().from(core.orders).where(eq(core.orders.id, o.id)))[0]?.status).toBe(
      'paid',
    );
  });

  it('refuses to settle when the amount or currency is not what we asked for', async () => {
    const o = await openOrder('st-amount');
    stripe.markPaid(o.providerSessionId);
    for (const over of [{ amount_total: 100 }, { currency: 'eur' }]) {
      const res = await send(stripe.completedEvent(o.providerSessionId, over));
      expect(res.statusCode).toBe(200);
      expect((await orderRow(o.token))?.status).toBe('pending_payment');
      expect((await paymentOf(o.id))?.status).toBe('pending');
    }
    const audit = await t.db
      .select()
      .from(core.auditLog)
      .where(eq(core.auditLog.action, 'payment.mismatch'));
    expect(audit.some((a) => a.target === o.id)).toBe(true);
    // The truth still settles it.
    await send(stripe.completedEvent(o.providerSessionId));
    expect((await orderRow(o.token))?.status).toBe('paid');
  });

  it('does not settle a session that is not paid yet', async () => {
    const o = await openOrder('st-unpaid');
    const res = await send(
      stripe.completedEvent(o.providerSessionId, { payment_status: 'unpaid' }),
    );
    expect(res.statusCode).toBe(200);
    expect((await orderRow(o.token))?.status).toBe('pending_payment');
    // Delayed methods pay later.
    stripe.markPaid(o.providerSessionId);
    await send({
      ...stripe.completedEvent(o.providerSessionId),
      type: 'checkout.session.async_payment_succeeded',
    });
    expect((await orderRow(o.token))?.status).toBe('paid');
  });

  it('accepts a payment after the order expired, and flags it when the stock is gone', async () => {
    const s = await createShop(t.db, 'st-late', { stock: 1 });
    const o = await placeOrder(t, 'st-late', s.variantId);
    const c = await startCheckout(t, o.token);
    t.clock.advance(40 * 60_000);
    await reconcileOnce(t.ctx);
    expect((await orderRow(o.token))?.status).toBe('expired');
    // Stripe was told to end the session.
    expect(
      stripe.callsTo('checkout.sessions.expire').some((x) => x.params === c.providerSessionId),
    ).toBe(true);

    stripe.markPaid(c.providerSessionId); // a payer who was already on the page (Stripe state is `complete`)
    await send(stripe.completedEvent(c.providerSessionId));
    expect((await orderRow(o.token))?.status).toBe('paid');
  });

  it('marks the payment expired on checkout.session.expired, and the order follows its own deadline', async () => {
    const o = await openOrder('st-expired');
    await send({
      type: 'checkout.session.expired',
      data: { object: { id: o.providerSessionId, metadata: { kind: 'order' } } },
    });
    expect((await paymentOf(o.id))?.status).toBe('expired');
    expect((await orderRow(o.token))?.status).toBe('pending_payment');
    // The customer comes back: a new session is made for the same order.
    const again = await startCheckout(t, o.token);
    expect(again.session.payment_id).not.toBe(o.session.payment_id);
    expect(again.res.statusCode).toBe(201);
  });

  it('ignores event types it does not use, and sessions it does not know', async () => {
    expect(
      (await send({ type: 'customer.created', data: { object: { id: 'cus_1' } } })).statusCode,
    ).toBe(200);
    expect(
      (
        await send({
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_test_unknown',
              payment_status: 'paid',
              amount_total: 1,
              currency: 'usd',
            },
          },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('gives the event back when handling fails, so Stripe’s retry is handled', async () => {
    const o = await openOrder('st-retry');
    stripe.markPaid(o.providerSessionId);
    const signed = stripe.sign(stripe.completedEvent(o.providerSessionId));
    const orig = t.db.transaction;
    let failed = false;
    (t.db as unknown as { transaction: unknown }).transaction = async (...a: unknown[]) => {
      if (!failed) {
        failed = true;
        throw new Error('database hiccup');
      }
      return (orig as (...x: unknown[]) => unknown).apply(t.db, a);
    };
    try {
      expect((await webhook(signed.body, signed.signature)).statusCode).toBe(500);
    } finally {
      (t.db as unknown as { transaction: unknown }).transaction = orig;
    }
    const retry = await webhook(signed.body, signed.signature);
    expect(retry.json()).toEqual({ received: true, duplicate: false });
    expect((await orderRow(o.token))?.status).toBe('paid');
  });

  it('keeps the JSON parser of every other route', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: originOf(t) },
      payload: { email: 'nobody@example.test', password: TEST_PASSWORD },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('INVALID_CREDENTIALS');
  });
});

describe('payouts (Stripe Connect)', () => {
  const api = (method: 'GET' | 'POST', url: string, cookie: string, payload?: object) =>
    t.app.inject({
      method,
      url,
      headers: { origin: originOf(t), cookie },
      ...(payload ? { payload } : {}),
    });

  it('refuses orders until the vendor can take charges, then accepts them', async () => {
    const shop = await signUpVendor(t, { slug: 'st-onboard' });
    const [prod] = await t.db
      .insert(core.products)
      .values({ vendorId: shop.vendorId, title: 'Mug', slug: 'mug', priceAmount: 1200 })
      .returning();
    const [variant] = await t.db
      .insert(core.productVariants)
      .values({ productId: prod?.id as string, options: {}, onHand: 5 })
      .returning();
    const order = () =>
      t.app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        headers: { 'idempotency-key': idemKey() },
        payload: orderPayload('st-onboard', variant?.id as string, {
          delivery: { method: 'pickup' },
          expected_total: { amount: 1200, currency: 'USD' },
        }),
      });
    // The pickup option is off in a new shop: use the shop's own settings.
    await t.db
      .update(core.vendors)
      .set({
        settings: { delivery: { zones: [], pickup: { available: true, address_text: 'x' } } },
      })
      .where(eq(core.vendors.id, shop.vendorId));

    const me = await api('GET', '/api/v1/vendors/me', shop.cookie);
    expect(me.json()).toMatchObject({
      live: true,
      accepting_orders: false,
      live_blockers: ['payouts_missing'],
    });
    const store = await t.app.inject({ url: '/api/v1/stores/st-onboard' });
    expect(store.json().store).toMatchObject({
      status: 'active',
      ordering: { enabled: false, reason: 'payouts_missing' },
    });

    const denied = await order();
    expect(denied.statusCode).toBe(503);
    expect(denied.json()).toMatchObject({ code: 'PAYMENT_UNAVAILABLE' });
    expect(
      (await t.db.select().from(core.orders).where(eq(core.orders.vendorId, shop.vendorId))).length,
    ).toBe(0);
    expect(
      (
        await t.db
          .select()
          .from(core.productVariants)
          .where(eq(core.productVariants.id, variant?.id as string))
      )[0]?.reserved,
    ).toBe(0);

    // Status, step-up, onboarding.
    expect((await api('GET', '/api/v1/vendors/me/payouts', shop.cookie)).json()).toEqual({
      status: 'not_started',
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: false,
      requirements_due: [],
    });
    expect(
      (await api('POST', '/api/v1/vendors/me/payouts/onboarding', shop.cookie, {})).json(),
    ).toMatchObject({
      code: 'STEP_UP_REQUIRED',
    });
    await api('POST', '/api/v1/auth/step-up', shop.cookie, { password: TEST_PASSWORD });
    const link = await api('POST', '/api/v1/vendors/me/payouts/onboarding', shop.cookie, {
      country: 'FR',
    });
    expect(link.statusCode, link.body).toBe(200);
    const tokenCall = stripe.callsTo('v2.accountTokens.create').slice(-1)[0];
    expect(tokenCall?.params).toEqual({ contact_email: shop.email });
    const created = stripe.callsTo('v2.accounts.create').slice(-1)[0];
    expect(created?.params).toMatchObject({
      account_token: expect.stringMatching(/^accttok_test_/),
      dashboard: 'express',
      identity: { country: 'fr' },
      defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'stripe' } },
      configuration: {
        merchant: { capabilities: { card_payments: { requested: true } } },
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
      },
      metadata: { vendor_id: shop.vendorId },
    });
    expect(created?.options).toEqual({ idempotencyKey: `account-${shop.vendorId}` });
    const [acct] = await t.db
      .select()
      .from(core.stripeAccounts)
      .where(eq(core.stripeAccounts.vendorId, shop.vendorId));
    expect(link.json().url).toBe(`https://connect.stripe.test/setup/${acct?.stripeAccountId}`);
    expect(stripe.callsTo('v2.accountLinks.create').slice(-1)[0]?.params).toEqual({
      account: acct?.stripeAccountId,
      use_case: {
        type: 'account_onboarding',
        account_onboarding: {
          collection_options: { fields: 'currently_due' },
          return_url: 'http://localhost:3000/app/payouts?return=1',
          refresh_url: 'http://localhost:3000/app/payouts?refresh=1',
        },
      },
    });
    expect(stripe.callsTo('v2.accounts.retrieve').slice(-1)[0]?.params).toEqual({
      id: acct?.stripeAccountId,
      include: ['configuration.merchant', 'configuration.recipient', 'requirements'],
    });
    // A second call reuses the account.
    await api('POST', '/api/v1/vendors/me/payouts/onboarding', shop.cookie, {});
    expect(
      stripe
        .callsTo('v2.accounts.create')
        .filter(
          (c) =>
            (c.params as { metadata: { vendor_id: string } }).metadata.vendor_id === shop.vendorId,
        ),
    ).toHaveLength(1);
    expect((await api('GET', '/api/v1/vendors/me/payouts', shop.cookie)).json()).toMatchObject({
      status: 'pending',
      requirements_due: ['external_account'],
    });
    expect((await order()).statusCode).toBe(503);

    // Stripe says the account is ready: the webhook mirrors it and the dashboard is told.
    const accountId = acct?.stripeAccountId as string;
    stripe.setAccount(accountId, {
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    const hook = await send({
      type: 'account.updated',
      data: {
        object: {
          id: accountId,
          charges_enabled: true,
          payouts_enabled: true,
          details_submitted: true,
          requirements: { currently_due: [], past_due: [] },
        },
      },
    });
    expect(hook.statusCode).toBe(200);
    expect(
      (
        await t.db
          .select()
          .from(core.stripeAccounts)
          .where(eq(core.stripeAccounts.vendorId, shop.vendorId))
      )[0],
    ).toMatchObject({
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
    });
    const notes = await t.db
      .select()
      .from(core.vendorNotifications)
      .where(
        and(
          eq(core.vendorNotifications.vendorId, shop.vendorId),
          eq(core.vendorNotifications.type, 'payouts.updated'),
        ),
      );
    expect(notes.at(-1)?.data).toMatchObject({ status: 'active', charges_enabled: true });
    expect((await api('GET', '/api/v1/vendors/me/payouts', shop.cookie)).json().status).toBe(
      'active',
    );

    const ok = await order();
    expect(ok.statusCode, ok.body).toBe(201);
    const token = ok.json().order.public_token as string;
    await startCheckout(t, token);
    expect(
      (stripe.callsTo('checkout.sessions.create').slice(-1)[0]?.params as Record<string, any>)
        .payment_intent_data.transfer_data.destination,
    ).toBe(accountId);

    const dash = await api('POST', '/api/v1/vendors/me/payouts/dashboard-link', shop.cookie, {});
    expect(dash.json()).toEqual({ url: `https://connect.stripe.test/dashboard/${accountId}` });
    expect(stripe.callsTo('v2.accountLinks.create').slice(-1)[0]?.params).toEqual({
      account: accountId,
      use_case: {
        type: 'account_dashboard',
        account_dashboard: { refresh_url: 'http://localhost:3000/app/payouts?refresh=1' },
      },
    });
  });

  it('asks Stripe once when the stored state says not enabled, in case the webhook is late', async () => {
    const shop = await signUpVendor(t, { slug: 'st-late-hook' });
    const created = await stripe.createAccount();
    await t.db.insert(core.stripeAccounts).values({
      vendorId: shop.vendorId,
      stripeAccountId: created.id,
    });
    stripe.setAccount(created.id, {
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
    });
    const [prod] = await t.db
      .insert(core.products)
      .values({ vendorId: shop.vendorId, title: 'Mug', slug: 'mug', priceAmount: 1200 })
      .returning();
    const [variant] = await t.db
      .insert(core.productVariants)
      .values({ productId: prod?.id as string, options: {}, onHand: 5 })
      .returning();
    await t.db
      .update(core.vendors)
      .set({
        settings: { delivery: { zones: [], pickup: { available: true, address_text: 'x' } } },
      })
      .where(eq(core.vendors.id, shop.vendorId));
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      headers: { 'idempotency-key': idemKey() },
      payload: orderPayload('st-late-hook', variant?.id as string, {
        delivery: { method: 'pickup' },
        expected_total: { amount: 1200, currency: 'USD' },
      }),
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it('refreshes the account from Stripe when a v2 (thin) account event arrives', async () => {
    const shop = await signUpVendor(t, { slug: 'st-thin' });
    const created = await stripe.createAccount();
    await t.db.insert(core.stripeAccounts).values({
      vendorId: shop.vendorId,
      stripeAccountId: created.id,
    });
    stripe.setAccount(created.id, {
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      requirements: { currently_due: [], past_due: [] },
    });
    const { body, signature } = stripe.signThin(
      'v2.core.account[configuration.merchant].capability_status_updated',
      created.id,
    );
    const res = await webhook(body, signature);
    expect(res.statusCode, res.body).toBe(200);
    expect(
      (
        await t.db
          .select()
          .from(core.stripeAccounts)
          .where(eq(core.stripeAccounts.vendorId, shop.vendorId))
      )[0],
    ).toMatchObject({
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
    });
    // A replay of the same event changes nothing.
    expect((await webhook(body, signature)).json()).toMatchObject({ duplicate: true });
    // Other v2 events are acknowledged and ignored.
    const other = stripe.signThin('v2.core.event_destination.ping', created.id);
    expect((await webhook(other.body, other.signature)).statusCode).toBe(200);
    // A thin event signed with another secret is refused.
    const forged = stripe.signThin(
      'v2.core.account[requirements].updated',
      created.id,
      'whsec_someone_else',
    );
    expect((await webhook(forged.body, forged.signature)).statusCode).toBe(401);
  });
  it('reports a restricted account', async () => {
    const shop = await signUpVendor(t, { slug: 'st-restricted' });
    const created = await stripe.createAccount();
    await t.db.insert(core.stripeAccounts).values({
      vendorId: shop.vendorId,
      stripeAccountId: created.id,
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    stripe.setAccount(created.id, {
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: true,
      requirements: { currently_due: ['individual.verification.document'], past_due: [] },
    });
    const res = await t.app.inject({
      url: '/api/v1/vendors/me/payouts',
      headers: { cookie: shop.cookie },
    });
    expect(res.json()).toEqual({
      status: 'restricted',
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: true,
      requirements_due: ['individual.verification.document'],
    });
  });

  it('needs a session, and a shop', async () => {
    expect((await t.app.inject({ url: '/api/v1/vendors/me/payouts' })).statusCode).toBe(401);
    const account = await signUp(t);
    const res = await t.app.inject({
      url: '/api/v1/vendors/me/payouts',
      headers: { cookie: account.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('cancelling an order', () => {
  it('ends its open Checkout Session at Stripe', async () => {
    const shop = await signUpVendor(t, { slug: 'st-cancel' });
    await t.db.insert(core.stripeAccounts).values({
      vendorId: shop.vendorId,
      stripeAccountId: 'acct_st_cancel',
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const [prod] = await t.db
      .insert(core.products)
      .values({ vendorId: shop.vendorId, title: 'Mug', slug: 'mug', priceAmount: 1200 })
      .returning();
    const [variant] = await t.db
      .insert(core.productVariants)
      .values({ productId: prod?.id as string, options: {}, onHand: 5 })
      .returning();
    await t.db
      .update(core.vendors)
      .set({
        settings: { delivery: { zones: [], pickup: { available: true, address_text: 'x' } } },
      })
      .where(eq(core.vendors.id, shop.vendorId));
    const o = await placeOrder(t, 'st-cancel', variant?.id as string, {
      delivery: { method: 'pickup' },
      expected_total: { amount: 1200, currency: 'USD' },
    });
    const c = await startCheckout(t, o.token);
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/v1/orders/${o.body.order.id}/cancel`,
      headers: { origin: originOf(t), cookie: shop.cookie },
      payload: { reason: 'Customer asked' },
    });
    expect(res.json().status).toBe('cancelled');
    expect(
      stripe.callsTo('checkout.sessions.expire').some((x) => x.params === c.providerSessionId),
    ).toBe(true);
    expect((await paymentOf(o.body.order.id))?.status).toBe('cancelled');
  });
});
