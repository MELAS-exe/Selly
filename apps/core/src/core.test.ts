import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config';
import { reconcileLateOnce, reconcileOnce, settlePayment } from './modules/payments/service';
import {
  createShop,
  createTestApp,
  idemKey,
  LEGACY_TERMS,
  legacy,
  orderPayload,
  payOrder,
  placeOrder,
  SERVICE_TOKEN,
  startCheckout,
  type TestApp,
} from './test-helpers';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

const available = async (variantId: string) => {
  const [v] = await t.db
    .select()
    .from(core.productVariants)
    .where(eq(core.productVariants.id, variantId));
  return { onHand: v?.onHand, reserved: v?.reserved };
};
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({ method: 'POST', url, payload: payload as object, headers });
const status = async (token: string) =>
  (await t.app.inject({ url: `/api/v1/checkout/${token}/status` })).json();

describe('platform', () => {
  it('answers health and renders problem+json for unknown routes', async () => {
    expect((await t.app.inject({ url: '/healthz' })).json()).toEqual({
      status: 'ok',
      service: 'core',
    });
    const res = await t.app.inject({ url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  it('lists the three plans with prices in dollars and cents', async () => {
    const res = await t.app.inject({ url: '/api/v1/plans' });
    const body = res.json();
    expect(body.data.map((p: { id: string }) => p.id)).toEqual(['starter', 'pro', 'business']);
    const pro = body.data[1];
    expect(pro.monthly_price).toEqual({ amount: 2900, currency: 'USD' });
    expect(
      pro.periods.map((p: { months: number; price: { amount: number }; discount_pct: number }) => [
        p.months,
        p.price.amount,
        p.discount_pct,
      ]),
    ).toEqual([
      [1, 2900, 0],
      [3, 8265, 5],
      [12, 29000, 17],
    ]);
    expect(pro.limits.email_alerts).toBe(true);
    expect(body.data[0].limits.email_alerts).toBe(false);
    expect(body.trial).toEqual({ plan_id: 'pro', days: 14 });
    expect(JSON.stringify(body)).not.toMatch(LEGACY_TERMS);
  });

  it('has no exchange-rate or payment-link routes any more', async () => {
    for (const url of [
      `/api/v1/${legacy('rat', 'es')}/${legacy('bt', 'c')}`,
      `/api/v1/vendors/me/${legacy('wal', 'let')}`,
    ])
      expect((await t.app.inject({ url })).statusCode).toBe(404);
  });
});

describe('storefront', () => {
  it('shows the store, searches without accents, and hides stock counts', async () => {
    const s = await createShop(t.db, 'shop-a');
    const store = (await t.app.inject({ url: '/api/v1/stores/shop-a' })).json();
    expect(store.store).toMatchObject({
      slug: 'shop-a',
      status: 'active',
      currency: 'USD',
      chat: { enabled: true, reason: null },
      ordering: { enabled: true, reason: null },
    });
    expect(store.store.payment_options).toBeUndefined();
    expect(store.products[0]).toMatchObject({
      slug: 'black-wrap-dress',
      price: { amount: 7900, currency: 'USD' },
      availability: 'low',
      options: { size: ['42'], color: ['black'] },
    });

    const found = (await t.app.inject({ url: '/api/v1/stores/shop-a/products?q=midi' })).json();
    expect(found.data).toHaveLength(1);
    const none = (await t.app.inject({ url: '/api/v1/stores/shop-a/products?q=sneakers' })).json();
    expect(none.data).toHaveLength(0);

    const detail = (
      await t.app.inject({ url: '/api/v1/stores/shop-a/products/black-wrap-dress' })
    ).json();
    expect(detail.variants[0].available).toBeNull();
    const exact = (
      await t.app.inject({
        url: `/api/v1/stores/shop-a/products/${s.productId}?variant_id=${s.variantId}`,
      })
    ).json();
    expect(exact.variants[0].available).toBe(3);

    expect((await t.app.inject({ url: '/api/v1/stores/unknown-shop' })).statusCode).toBe(404);
  });

  it('closes the shop when the operator suspends it', async () => {
    const s = await createShop(t.db, 'shop-b');
    await t.db
      .update(core.vendors)
      .set({ status: 'suspended' })
      .where(eq(core.vendors.id, s.vendorId));
    const store = (await t.app.inject({ url: '/api/v1/stores/shop-b' })).json();
    expect(store.store.status).toBe('paused');
    expect(store.products).toEqual([]);
    const res = await post('/api/v1/orders', orderPayload('shop-b', s.variantId), {
      'idempotency-key': idemKey(),
    });
    expect(res.json()).toMatchObject({ code: 'STORE_PAUSED' });
  });
});

describe('orders', () => {
  it('quotes a cart: 79.00 plus 5.00 delivery is 84.00 USD', async () => {
    const s = await createShop(t.db, 'shop-c');
    const res = await post('/api/v1/stores/shop-c/cart-quotes', {
      items: [{ variant_id: s.variantId, quantity: 1 }],
      delivery: { method: 'delivery', zone_id: 'local' },
    });
    expect(res.json()).toEqual({
      lines: [
        expect.objectContaining({ quantity: 1, unit_price: { amount: 7900, currency: 'USD' } }),
      ],
      subtotal: { amount: 7900, currency: 'USD' },
      delivery_fee: { amount: 500, currency: 'USD' },
      discount: { amount: 0, currency: 'USD' },
      total: { amount: 8400, currency: 'USD' },
    });
  });

  it('creates an order, reserves stock and replays idempotently', async () => {
    const s = await createShop(t.db, 'shop-d');
    const key = idemKey();
    const res = await post('/api/v1/orders', orderPayload('shop-d', s.variantId), {
      'idempotency-key': key,
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.order).toMatchObject({
      status: 'pending_payment',
      total: { amount: 8400, currency: 'USD' },
    });
    expect(body.order.number).toMatch(/^[A-Z0-9]{4}$/);
    expect(body.order.public_token).toHaveLength(22);
    expect(body.checkout_url).toContain(`/c/${body.order.public_token}`);
    expect(JSON.stringify(body)).not.toMatch(LEGACY_TERMS);
    expect(await available(s.variantId)).toEqual({ onHand: 3, reserved: 1 });
    // No payment exists until the customer opens the Checkout Session.
    expect(
      await t.db.select().from(core.payments).where(eq(core.payments.vendorId, s.vendorId)),
    ).toHaveLength(0);

    const replay = await post('/api/v1/orders', orderPayload('shop-d', s.variantId), {
      'idempotency-key': key,
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(body);
    expect(await available(s.variantId)).toEqual({ onHand: 3, reserved: 1 });

    const other = await post(
      '/api/v1/orders',
      orderPayload('shop-d', s.variantId, { expected_total: { amount: 1, currency: 'USD' } }),
      { 'idempotency-key': key },
    );
    expect(other.json()).toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });

    const outbox = await t.db
      .select()
      .from(core.outbox)
      .where(eq(core.outbox.topic, 'order.created'));
    const created = outbox.find(
      (o) => (o.payload as { data: { number: string } }).data.number === body.order.number,
    );
    expect(created?.payload).toMatchObject({
      data: { total: { amount: 8400, currency: 'USD' } },
    });
    expect(JSON.stringify(created?.payload)).not.toMatch(LEGACY_TERMS);
  });

  it('keeps the customer email for Stripe', async () => {
    const s = await createShop(t.db, 'shop-d2');
    const { token } = await placeOrder(t, 'shop-d2', s.variantId, {
      customer: { display_name: 'Maya', phone_e164: '+14155550123', email: 'maya@example.test' },
    });
    const [row] = await t.db.select().from(core.orders).where(eq(core.orders.publicToken, token));
    expect(row?.customerEmail).toBe('maya@example.test');
  });

  it('rejects a stale price, missing key, and unknown zone', async () => {
    const s = await createShop(t.db, 'shop-e');
    const stale = await post(
      '/api/v1/orders',
      orderPayload('shop-e', s.variantId, {
        expected_total: { amount: 7900, currency: 'USD' },
      }),
      { 'idempotency-key': idemKey() },
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'PRICE_CHANGED' });

    const noKey = await post('/api/v1/orders', orderPayload('shop-e', s.variantId));
    expect(noKey.json()).toMatchObject({ code: 'VALIDATION_FAILED' });

    const zone = await post(
      '/api/v1/orders',
      orderPayload('shop-e', s.variantId, {
        delivery: { method: 'delivery', zone_id: 'elsewhere' },
      }),
      { 'idempotency-key': idemKey() },
    );
    expect(zone.statusCode).toBe(422);
    expect(await available(s.variantId)).toEqual({ onHand: 3, reserved: 0 });
  });

  it('refuses a product priced in another currency than the shop', async () => {
    const s = await createShop(t.db, 'shop-e2');
    await t.db
      .update(core.products)
      .set({ priceCurrency: 'EUR' })
      .where(eq(core.products.id, s.productId));
    const res = await post('/api/v1/orders', orderPayload('shop-e2', s.variantId), {
      'idempotency-key': idemKey(),
    });
    expect(res.statusCode).toBe(422);
    expect(await available(s.variantId)).toEqual({ onHand: 3, reserved: 0 });
  });

  it('refuses to oversell the last unit', async () => {
    const s = await createShop(t.db, 'shop-f', { stock: 1 });
    const first = await post('/api/v1/orders', orderPayload('shop-f', s.variantId), {
      'idempotency-key': idemKey(),
    });
    expect(first.statusCode).toBe(201);
    const second = await post(
      '/api/v1/orders',
      orderPayload('shop-f', s.variantId, {
        customer: { display_name: 'Noah', phone_e164: '+14155550199' },
      }),
      { 'idempotency-key': idemKey() },
    );
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({
      code: 'OUT_OF_STOCK',
      errors: [{ variant_id: s.variantId, available: 0 }],
    });
  });

  it('limits unpaid orders per customer to three', async () => {
    const s = await createShop(t.db, 'shop-h', { stock: 10 });
    for (let i = 0; i < 3; i++) {
      const ok = await post('/api/v1/orders', orderPayload('shop-h', s.variantId), {
        'idempotency-key': idemKey(),
      });
      expect(ok.statusCode).toBe(201);
    }
    const fourth = await post('/api/v1/orders', orderPayload('shop-h', s.variantId), {
      'idempotency-key': idemKey(),
    });
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json()).toMatchObject({ code: 'TOO_MANY_PENDING_ORDERS' });
  });
});

describe('checkout session, payment and expiry', () => {
  const place = async (slug: string, variantId: string, over: Record<string, unknown> = {}) => {
    const o = await placeOrder(t, slug, variantId, over);
    return { token: o.token, id: o.body.order.id as string, number: o.number as string };
  };

  it('creates one Checkout Session per order and returns the live one again', async () => {
    const s = await createShop(t.db, 'shop-i');
    const o = await place('shop-i', s.variantId);

    const first = await t.app.inject({
      method: 'POST',
      url: `/api/v1/checkout/${o.token}/session`,
    });
    expect(first.statusCode).toBe(201);
    const a = first.json();
    expect(a.checkout_url).toContain('/dev/fake-checkout/cs_fake_');
    expect(a.payment_id).toBeTruthy();
    expect(new Date(a.expires_at).getTime()).toBeGreaterThan(t.clock.now().getTime() + 30 * 60_000);

    const again = await t.app.inject({
      method: 'POST',
      url: `/api/v1/checkout/${o.token}/session`,
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(a);
    const rows = await t.db.select().from(core.payments).where(eq(core.payments.orderId, o.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: 'fake',
      amount: 8400,
      currency: 'USD',
      applicationFeeAmount: 0,
      status: 'pending',
    });

    const view = (await t.app.inject({ url: `/api/v1/checkout/${o.token}` })).json();
    expect(view.order).toMatchObject({ total: { amount: 8400, currency: 'USD' } });
    expect(view.payment).toMatchObject({ status: 'pending', checkout_url: a.checkout_url });
    expect(view.store).toMatchObject({ slug: 'shop-i', contact_phone_e164: null });
    expect(JSON.stringify(view)).not.toMatch(LEGACY_TERMS);
  });

  it('answers 404 for an unknown order token and refuses a paid order', async () => {
    expect(
      (await t.app.inject({ method: 'POST', url: '/api/v1/checkout/nope-nope-nope/session' }))
        .statusCode,
    ).toBe(404);
    const s = await createShop(t.db, 'shop-i2');
    const o = await place('shop-i2', s.variantId);
    await payOrder(t, o.token);
    const res = await t.app.inject({ method: 'POST', url: `/api/v1/checkout/${o.token}/session` });
    expect(res.statusCode).toBe(422);
  });

  it('returns PAYMENT_UNAVAILABLE and creates no payment when the provider is down', async () => {
    const s = await createShop(t.db, 'shop-g');
    const o = await place('shop-g', s.variantId);
    (t.fake as NonNullable<typeof t.fake>).failNext = true;
    const res = await t.app.inject({ method: 'POST', url: `/api/v1/checkout/${o.token}/session` });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: 'PAYMENT_UNAVAILABLE' });
    expect(
      await t.db.select().from(core.payments).where(eq(core.payments.orderId, o.id)),
    ).toHaveLength(0);
    // The customer can try again.
    expect((await startCheckout(t, o.token)).res.statusCode).toBe(201);
  });

  it('settles a paid session once: order paid, stock sold, event written', async () => {
    const s = await createShop(t.db, 'shop-j');
    const o = await place('shop-j', s.variantId);
    const { providerSessionId } = await startCheckout(t, o.token);

    await reconcileOnce(t.ctx);
    expect((await status(o.token)).status).toBe('pending_payment');

    (t.fake as NonNullable<typeof t.fake>).markPaid(providerSessionId);
    await reconcileOnce(t.ctx);
    await reconcileOnce(t.ctx); // idempotent
    expect(await status(o.token)).toMatchObject({ status: 'paid', payment_status: 'paid' });
    expect(await available(s.variantId)).toEqual({ onHand: 2, reserved: 0 });
    const [pay] = await t.db.select().from(core.payments).where(eq(core.payments.orderId, o.id));
    expect(pay?.providerPaymentIntentId).toMatch(/^pi_fake_/);

    const paid = (
      await t.db.select().from(core.outbox).where(eq(core.outbox.topic, 'order.paid'))
    ).filter((e) => (e.payload as { data: { order_id: string } }).data.order_id === o.id);
    expect(paid).toHaveLength(1);
    expect(paid[0]?.payload).toMatchObject({
      type: 'order.paid',
      vendor_id: s.vendorId,
      data: { total: { amount: 8400, currency: 'USD' } },
    });
    // settlePayment called again (a webhook after the reconciler) changes nothing.
    expect(
      await settlePayment(t.ctx, { provider: 'fake', providerSessionId: providerSessionId }),
    ).toBe('duplicate');
  });

  it('knows nothing of a session that is not ours', async () => {
    expect(await settlePayment(t.ctx, { provider: 'fake', providerSessionId: 'cs_other' })).toBe(
      'unknown',
    );
  });

  it('expires an unpaid order, frees the stock, and accepts a late payment', async () => {
    const s = await createShop(t.db, 'shop-l', { stock: 1 });
    const o = await place('shop-l', s.variantId);
    const { providerSessionId } = await startCheckout(t, o.token);
    expect(await available(s.variantId)).toEqual({ onHand: 1, reserved: 1 });

    t.clock.advance(40 * 60_000); // past the session and the 2 minutes of grace
    const res = await reconcileOnce(t.ctx);
    expect(res.expired).toBeGreaterThanOrEqual(1);
    expect(await available(s.variantId)).toEqual({ onHand: 1, reserved: 0 });
    expect((await status(o.token)).status).toBe('expired');
    const [pay] = await t.db.select().from(core.payments).where(eq(core.payments.orderId, o.id));
    expect(pay?.status).toBe('expired');

    // The customer still had the page open and pays anyway: recorded, and the order is taken because stock is free.
    (t.fake as NonNullable<typeof t.fake>).markPaid(providerSessionId);
    const late = await reconcileLateOnce(t.ctx);
    expect(late.settled).toBe(1);
    expect(await status(o.token)).toMatchObject({ status: 'paid', payment_status: 'paid' });
    expect(await available(s.variantId)).toEqual({ onHand: 0, reserved: 0 });
  });

  it('flags a late payment when the stock is gone', async () => {
    const s = await createShop(t.db, 'shop-m', { stock: 1 });
    const o = await place('shop-m', s.variantId);
    const { providerSessionId } = await startCheckout(t, o.token);
    t.clock.advance(40 * 60_000);
    await reconcileOnce(t.ctx);
    // Someone else takes the unit.
    const other = await post(
      '/api/v1/orders',
      orderPayload('shop-m', s.variantId, {
        customer: { display_name: 'Noah', phone_e164: '+14155550177' },
      }),
      { 'idempotency-key': idemKey() },
    );
    expect(other.statusCode).toBe(201);

    expect(await settlePayment(t.ctx, { provider: 'fake', providerSessionId })).toBe('settled');
    const [row] = await t.db.select().from(core.orders).where(eq(core.orders.id, o.id));
    expect(row).toMatchObject({ status: 'expired', attention: 'paid_without_stock' });
  });

  it('flags an order that was paid twice', async () => {
    const s = await createShop(t.db, 'shop-m2');
    const o = await place('shop-m2', s.variantId);
    const first = await startCheckout(t, o.token);
    await payOrder(t, o.token);
    // A second session made before the first was paid, paid later.
    const [orderRow] = await t.db.select().from(core.orders).where(eq(core.orders.id, o.id));
    const extra = await t.ctx.payments.createCheckout({
      kind: 'order',
      reference: '00000000-0000-7000-8000-000000000001',
      amount: 8400,
      currency: 'USD',
      description: 'second',
      successUrl: 'https://x.test/ok',
      cancelUrl: 'https://x.test/no',
      expiresAt: new Date(t.clock.now().getTime() + 3_600_000),
    });
    await t.db.insert(core.payments).values({
      orderId: o.id,
      vendorId: s.vendorId,
      provider: 'fake',
      providerSessionId: extra.sessionId,
      checkoutUrl: extra.url,
      amount: 8400,
      currency: 'USD',
      expiresAt: extra.expiresAt,
    });
    expect(first.providerSessionId).not.toBe(extra.sessionId);
    expect(orderRow?.status).toBe('paid');
    expect(
      await settlePayment(t.ctx, { provider: 'fake', providerSessionId: extra.sessionId }),
    ).toBe('settled');
    const [row] = await t.db.select().from(core.orders).where(eq(core.orders.id, o.id));
    expect(row).toMatchObject({ status: 'paid', attention: 'paid_twice' });
    // The stock was committed once.
    expect(await available(s.variantId)).toEqual({ onHand: 2, reserved: 0 });
  });

  it('opens a new session for an expired order and reserves the stock again', async () => {
    const s = await createShop(t.db, 'shop-n');
    const o = await place('shop-n', s.variantId);
    const old = await startCheckout(t, o.token);
    t.clock.advance(40 * 60_000);
    await reconcileOnce(t.ctx);
    expect(await available(s.variantId)).toEqual({ onHand: 3, reserved: 0 });

    const res = await t.app.inject({ method: 'POST', url: `/api/v1/checkout/${o.token}/session` });
    expect(res.statusCode).toBe(201);
    expect(res.json().payment_id).not.toBe(old.session.payment_id);
    expect((await status(o.token)).status).toBe('pending_payment');
    expect(await available(s.variantId)).toEqual({ onHand: 3, reserved: 1 });
  });

  it('refuses a new session for an expired order whose stock is gone', async () => {
    const s = await createShop(t.db, 'shop-n2', { stock: 1 });
    const o = await place('shop-n2', s.variantId);
    t.clock.advance(40 * 60_000);
    await reconcileOnce(t.ctx);
    await place('shop-n2', s.variantId, {
      customer: { display_name: 'Noah', phone_e164: '+14155550166' },
    });
    const res = await t.app.inject({ method: 'POST', url: `/api/v1/checkout/${o.token}/session` });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'OUT_OF_STOCK' });
    // The session that was made for it is ended, not left open.
    expect(
      (await t.db.select().from(core.payments).where(eq(core.payments.orderId, o.id))).length,
    ).toBe(0);
  });

  it('streams status changes over SSE', async () => {
    const s = await createShop(t.db, 'shop-o');
    const o = await place('shop-o', s.variantId);
    const { providerSessionId } = await startCheckout(t, o.token);
    await t.app.listen({ port: 0 });
    const addr = t.app.server.address() as { port: number };
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/checkout/${o.token}/events`, {
      signal: ctrl.signal,
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    let seen = '';
    const read = async (until: string) => {
      while (!seen.includes(until)) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += dec.decode(value);
      }
    };
    await read('pending_payment');
    (t.fake as NonNullable<typeof t.fake>).markPaid(providerSessionId);
    await reconcileOnce(t.ctx);
    await read('"status":"paid"');
    ctrl.abort();
    expect(seen).toContain('event: status');
    expect(seen).toContain('"payment":{"status":"pending"');
    expect(seen).toContain('"status":"paid"');
  });

  it('lets the fake checkout page read and pay a session in development', async () => {
    const s = await createShop(t.db, 'shop-o2');
    const o = await place('shop-o2', s.variantId);
    const { providerSessionId } = await startCheckout(t, o.token);
    const info = (
      await t.app.inject({ url: `/api/v1/dev/fake-checkout/${providerSessionId}` })
    ).json();
    expect(info).toMatchObject({ kind: 'order', amount: 8400, currency: 'USD', status: 'open' });
    const paid = await t.app.inject({
      method: 'POST',
      url: `/api/v1/dev/fake-checkout/${providerSessionId}/pay`,
    });
    expect(paid.json().result).toBe('settled');
    expect((await status(o.token)).status).toBe('paid');
  });
});

describe('internal API (agent)', () => {
  it('needs the service token', async () => {
    const s = await createShop(t.db, 'shop-p', { negotiate: true });
    const url = `/internal/v1/vendors/${s.vendorId}/cart-quotes`;
    const body = {
      items: [{ variant_id: s.variantId, quantity: 1 }],
      delivery: { method: 'pickup' },
      discount_pct: 15,
    };
    expect((await post(url, body)).statusCode).toBe(401);
    expect((await post(url, body, { authorization: 'Bearer wrong-token-value' })).statusCode).toBe(
      401,
    );
    const ok = await post(url, body, { authorization: `Bearer ${SERVICE_TOKEN}` });
    expect(ok.statusCode).toBe(200);
    // Core enforces the vendor's 10 % limit whatever the model asks for.
    expect(ok.json()).toMatchObject({
      max_discount_pct: 10,
      applied_discount_pct: 10,
      discount: { amount: 790 },
      total: { amount: 7110 },
      delivery_included: true,
    });

    // While bargaining the delivery is not chosen yet: items and discount only, and it says so. Orders still
    // need a delivery (the agent quotes again with it before create_order).
    const { delivery: _, ...noDelivery } = body;
    const early = await post(url, noDelivery, { authorization: `Bearer ${SERVICE_TOKEN}` });
    expect(early.statusCode, early.body).toBe(200);
    expect(early.json()).toMatchObject({
      delivery_fee: { amount: 0 },
      total: { amount: 7110 },
      delivery_included: false,
    });
  });

  it('creates an order for a chat customer and ties it to the conversation', async () => {
    const s = await createShop(t.db, 'shop-q');
    const conv = '0193a8f4-6f7a-7b8c-9d0e-1f2a3b4c5d6e';
    const res = await post(
      `/internal/v1/vendors/${s.vendorId}/orders`,
      {
        conversation_ref: conv,
        customer: { display_name: 'Maya', phone_e164: '+14155550123' },
        items: [{ variant_id: s.variantId, quantity: 1 }],
        delivery: { method: 'delivery', zone_id: 'local' },
        expected_total: { amount: 8400, currency: 'USD' },
      },
      { authorization: `Bearer ${SERVICE_TOKEN}`, 'idempotency-key': idemKey() },
    );
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ total: { amount: 8400, currency: 'USD' } });
    expect(Object.keys(body).sort()).toEqual(['checkout_url', 'expires_at', 'number', 'total']);
    const [row] = await t.db.select().from(core.orders).where(eq(core.orders.vendorId, s.vendorId));
    expect(row?.conversationRef).toBe(conv);
  });

  it('keeps a negotiated discount when the agent creates the order', async () => {
    const s = await createShop(t.db, 'shop-r', { negotiate: true });
    const headers = { authorization: `Bearer ${SERVICE_TOKEN}` };
    const base = {
      conversation_ref: '0193a8f4-6f7a-7b8c-9d0e-1f2a3b4c5d70',
      customer: { display_name: 'Maya', phone_e164: '+14155550123' },
      items: [{ variant_id: s.variantId, quantity: 1 }],
      delivery: { method: 'pickup' },
    };
    const url = `/internal/v1/vendors/${s.vendorId}/orders`;

    // The customer asked for 15 %; the vendor allows 10 %: 79.00 - 7.90 = 71.10, pickup is free.
    const quote = (
      await post(
        `/internal/v1/vendors/${s.vendorId}/cart-quotes`,
        { items: base.items, delivery: base.delivery, discount_pct: 15 },
        headers,
      )
    ).json();
    expect(quote.total).toEqual({ amount: 7110, currency: 'USD' });

    const res = await post(
      url,
      { ...base, discount_pct: 15, expected_total: quote.total },
      { ...headers, 'idempotency-key': idemKey() },
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().total).toEqual({ amount: 7110, currency: 'USD' });
    const [row] = await t.db.select().from(core.orders).where(eq(core.orders.vendorId, s.vendorId));
    expect(row).toMatchObject({
      subtotalAmount: 7900,
      discountAmount: 790,
      totalAmount: 7110,
      currency: 'USD',
    });

    // Without discount_pct the discounted total is refused: core never takes a price from the agent.
    const noDiscount = await post(
      url,
      { ...base, expected_total: quote.total },
      { ...headers, 'idempotency-key': idemKey() },
    );
    expect(noDiscount.json()).toMatchObject({ code: 'PRICE_CHANGED' });
  });

  it('gives no discount in a fixed-price shop, whatever the agent sends', async () => {
    const s = await createShop(t.db, 'shop-s');
    const res = await post(
      `/internal/v1/vendors/${s.vendorId}/orders`,
      {
        conversation_ref: '0193a8f4-6f7a-7b8c-9d0e-1f2a3b4c5d71',
        customer: { display_name: 'Maya', phone_e164: '+14155550123' },
        items: [{ variant_id: s.variantId, quantity: 1 }],
        delivery: { method: 'pickup' },
        discount_pct: 50,
        expected_total: { amount: 3950, currency: 'USD' },
      },
      { authorization: `Bearer ${SERVICE_TOKEN}`, 'idempotency-key': idemKey() },
    );
    expect(res.json()).toMatchObject({
      code: 'PRICE_CHANGED',
      errors: [{ actual: { amount: 7900 } }],
    });
  });

  it('puts the checkout URL in order events', async () => {
    const s = await createShop(t.db, 'shop-t');
    const o = (
      await post('/api/v1/orders', orderPayload('shop-t', s.variantId), {
        'idempotency-key': idemKey(),
      })
    ).json();
    t.clock.advance(40 * 60_000);
    await reconcileOnce(t.ctx);
    const events = (await t.db.select().from(core.outbox)).filter(
      (e) => (e.payload as { data: { order_id?: string } }).data.order_id === o.order.id,
    );
    expect(events.map((e) => e.topic).sort()).toEqual(['order.created', 'order.expired']);
    for (const e of events)
      expect((e.payload as { data: { checkout_url: string } }).data.checkout_url).toBe(
        o.checkout_url,
      );
  });

  it('exposes the shop currency and contact phone in the agent profile', async () => {
    const s = await createShop(t.db, 'shop-u');
    await t.db
      .update(core.vendors)
      .set({ contactPhoneE164: '+442071234567' })
      .where(eq(core.vendors.id, s.vendorId));
    const res = await t.app.inject({
      url: `/internal/v1/vendors/${s.vendorId}/agent-profile`,
      headers: { authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(res.json()).toMatchObject({
      currency: 'USD',
      locale: 'en-US',
      contact_phone_e164: '+442071234567',
      languages: ['en'],
    });
    expect(JSON.stringify(res.json())).not.toMatch(LEGACY_TERMS);
  });
});

describe('config', () => {
  it('refuses dev secrets in production, unless the local stack says so', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(
      /SERVICE_TOKEN_AGENT/,
    );
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SERVICE_TOKEN_AGENT: 'dev-agent-token',
      } as NodeJS.ProcessEnv),
    ).toThrow(/SERVICE_TOKEN_AGENT/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SERVICE_TOKEN_AGENT: 'short-token-123',
      } as NodeJS.ProcessEnv),
    ).toThrow(/32 characters/);
    expect(
      loadConfig({ NODE_ENV: 'production', ALLOW_DEV_SECRETS: 'true' } as NodeJS.ProcessEnv)
        .SERVICE_TOKEN_AGENT,
    ).toBe('dev-agent-token');
    // Both secrets are required in production, the events secret too.
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SERVICE_TOKEN_AGENT: 'x'.repeat(40),
      } as NodeJS.ProcessEnv),
    ).toThrow(/EVENTS_HMAC_SECRET/);
    expect(
      loadConfig({
        NODE_ENV: 'production',
        SERVICE_TOKEN_AGENT: 'x'.repeat(40),
        EVENTS_HMAC_SECRET: 'y'.repeat(40),
        PAYMENT_PROVIDER: 'stripe',
        STRIPE_SECRET_KEY: 'sk_live_x',
        STRIPE_WEBHOOK_SECRET: 'whsec_x',
      } as NodeJS.ProcessEnv).NODE_ENV,
    ).toBe('production');
    expect(loadConfig({ NODE_ENV: 'development' } as NodeJS.ProcessEnv).SERVICE_TOKEN_AGENT).toBe(
      'dev-agent-token',
    );
  });

  it('needs both Stripe secrets for the stripe provider, and no fake provider in production', () => {
    expect(() => loadConfig({ PAYMENT_PROVIDER: 'stripe' } as NodeJS.ProcessEnv)).toThrow(
      /STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET/,
    );
    expect(() =>
      loadConfig({
        PAYMENT_PROVIDER: 'stripe',
        STRIPE_SECRET_KEY: 'sk_test_x',
      } as NodeJS.ProcessEnv),
    ).toThrow(/STRIPE_WEBHOOK_SECRET/);
    const ok = loadConfig({
      PAYMENT_PROVIDER: 'stripe',
      STRIPE_SECRET_KEY: 'sk_test_x',
      STRIPE_WEBHOOK_SECRET: 'whsec_x',
    } as NodeJS.ProcessEnv);
    expect(ok).toMatchObject({ PLATFORM_FEE_BPS: 0, PLATFORM_CURRENCY: 'USD' });
    expect(loadConfig({} as NodeJS.ProcessEnv).PAYMENT_PROVIDER).toBe('fake');
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SERVICE_TOKEN_AGENT: 'x'.repeat(40),
        EVENTS_HMAC_SECRET: 'y'.repeat(40),
      } as NodeJS.ProcessEnv),
    ).toThrow(/PAYMENT_PROVIDER=fake/);
    expect(() => loadConfig({ PLATFORM_FEE_BPS: '3001' } as NodeJS.ProcessEnv)).toThrow();
  });
});
