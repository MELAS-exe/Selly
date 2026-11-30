// Paying for Selly (architecture.md section 3.7): the free trial, Stripe Billing subscriptions (Checkout, invoices,
// failed payments, cancellation, portal, reconciler) and the status job. The fake provider stands in for Stripe and
// "sends" the webhook events through handleStripeEvent, like the dev checkout page does.
import { core } from '@selly/db';
import { and, desc, eq } from '@selly/db/orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FakeEvent } from './modules/payments/fake';
import { invoiceObject, subscriptionObject } from './modules/payments/subscription-shapes';
import {
  assertContract,
  createShop,
  createTestApp,
  createVendorSession,
  handleStripeEvent,
  idemKey,
  LEGACY_TERMS,
  reconcileSubscriptions,
  runSubscriptionJob,
  type TestApp,
} from './testing';
import { addMonths } from './util';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

const DAY = 86_400_000;
const ORIGIN = 'http://localhost:3000';
let seq = 0;

async function call(
  method: 'GET' | 'POST',
  template: string,
  url: string,
  cookie: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await t.app.inject({
    method,
    url,
    headers: { origin: ORIGIN, cookie: `selly_session=${cookie}`, ...headers },
    remoteAddress: `10.9.${Math.floor(++seq / 250)}.${seq % 250}`,
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  const json = res.body ? res.json() : undefined;
  assertContract(method, template, res.statusCode, json);
  return { status: res.statusCode, body: json };
}

const SUB = '/api/v1/vendors/me/subscription';
const CHECKOUT = '/api/v1/vendors/me/subscription/checkout';
const PORTAL = '/api/v1/vendors/me/subscription/portal';
const PAYMENTS = '/api/v1/vendors/me/subscription/payments';
const view = (cookie: string) => call('GET', SUB, SUB, cookie);
const buy = (cookie: string, plan_id: string, months: number, key = idemKey()) =>
  call('POST', CHECKOUT, CHECKOUT, cookie, { plan_id, months }, { 'idempotency-key': key });
const stepUp = (cookie: string) =>
  call('POST', '/api/v1/auth/step-up', '/api/v1/auth/step-up', cookie, {
    password: 'correct horse battery',
  });

const fake = () => t.fake as NonNullable<typeof t.fake>;
/** What Stripe would send: the handler claims each event id once, like the webhook route. */
const deliver = async (events: FakeEvent[]) => {
  for (const e of events) await handleStripeEvent(t.ctx, e, 'fake');
};

/** A shop and a signed-in session. `sub` sets a subscription without Stripe, relative to the test clock. */
async function shop(
  slug: string,
  sub?: { plan: string; status?: 'active' | 'trialing'; endsInDays: number },
) {
  const s = await createShop(t.db, slug, { plan: null });
  const { cookie } = await createVendorSession(t, s.vendorId);
  if (sub) {
    const now = t.clock.now();
    await t.db.insert(core.subscriptions).values({
      vendorId: s.vendorId,
      planId: sub.plan,
      status: sub.status ?? 'active',
      currentPeriodStart: new Date(now.getTime() - 30 * DAY),
      currentPeriodEnd: new Date(now.getTime() + sub.endsInDays * DAY),
    });
  }
  return { ...s, cookie };
}

/** The vendor goes through Stripe Checkout and pays: the fake Stripe starts the subscription and sends its events. */
async function subscribe(s: { cookie: string }, plan: string, months: number) {
  const res = await buy(s.cookie, plan, months);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const session = (res.body.checkout_url as string).split('/').pop() as string;
  const started = fake().activateSubscription(session);
  await deliver(started.events);
  return { ...started, session, checkoutUrl: res.body.checkout_url as string };
}

const subRow = async (vendorId: string) =>
  (
    await t.db.select().from(core.subscriptions).where(eq(core.subscriptions.vendorId, vendorId))
  )[0];

const invoices = (vendorId: string) =>
  t.db
    .select()
    .from(core.subscriptionInvoices)
    .where(eq(core.subscriptionInvoices.vendorId, vendorId))
    .orderBy(desc(core.subscriptionInvoices.createdAt), desc(core.subscriptionInvoices.id));

const notifications = (vendorId: string) =>
  t.db
    .select()
    .from(core.vendorNotifications)
    .where(
      and(
        eq(core.vendorNotifications.vendorId, vendorId),
        eq(core.vendorNotifications.type, 'subscription.updated'),
      ),
    );

const audits = (vendorId: string, action: string) =>
  t.db
    .select()
    .from(core.auditLog)
    .where(and(eq(core.auditLog.target, vendorId), eq(core.auditLog.action, action)));

/** Moves the test clock to ms after date. */
const moveTo = (date: Date, ms = 0) =>
  t.clock.advance(date.getTime() + ms - t.clock.now().getTime());
/** A session cookie made now: the clock jumps below make the first one expire. */
const relogin = async (s: { vendorId: string }) =>
  (await createVendorSession(t, s.vendorId)).cookie;

const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
let eventSeq = 0;
/** An event Stripe could send, made by hand: for what the fake Stripe never produces (discounts, wrong prices). */
const event = (type: string, object: Record<string, unknown>): FakeEvent => ({
  id: `evt_hand_${++eventSeq}`,
  type,
  data: { object },
});

describe('trial', () => {
  it('gives 14 days of Pro, and is used once per account email', async () => {
    const a = await shop('trial-a');
    const none = await view(a.cookie);
    expect(none.body).toMatchObject({ subscription: null, plan: null });
    expect(none.body.actions).toEqual(['start_trial', 'subscribe']);

    const started = await call('POST', `${SUB}/trial`, `${SUB}/trial`, a.cookie, {
      plan_id: 'pro',
    });
    expect(started.status).toBe(201);
    const now = t.clock.now().getTime();
    expect(started.body.subscription).toMatchObject({
      plan_id: 'pro',
      status: 'trialing',
      trial: true,
      managed: false,
      billing_months: null,
      cancel_at_period_end: false,
      current_period_end: at(now + 14 * DAY),
    });
    expect(started.body.actions).toEqual(['subscribe']);

    const again = await call('POST', `${SUB}/trial`, `${SUB}/trial`, a.cookie, { plan_id: 'pro' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('TRIAL_ALREADY_USED');

    // An email that already had its trial gets no second one, for another shop.
    const b = await shop('trial-b');
    const [acct] = await t.db
      .select()
      .from(core.vendorAccounts)
      .where(eq(core.vendorAccounts.vendorId, b.vendorId));
    await t.db
      .insert(core.trialClaims)
      .values({ claimKey: `email:${acct?.email}`, vendorId: a.vendorId });
    expect((await view(b.cookie)).body.actions).toEqual(['subscribe']);
    const second = await call('POST', `${SUB}/trial`, `${SUB}/trial`, b.cookie, {
      plan_id: 'pro',
    });
    expect(second.status).toBe(409);
    expect(second.body.errors).toEqual([{ claim: 'email' }]);
    expect(await subRow(b.vendorId)).toBeUndefined();

    // The agent hears about the new plan.
    const [event] = await t.db.select().from(core.outbox).where(eq(core.outbox.key, a.vendorId));
    expect(event?.topic).toBe('entitlements.changed');
  });

  it('an unpaid trial closes the shop as soon as it ends, with no grace', async () => {
    const s = await shop('trial-ends');
    await call('POST', `${SUB}/trial`, `${SUB}/trial`, s.cookie, { plan_id: 'pro' });
    const store = () =>
      t.app.inject({ method: 'GET', url: '/api/v1/stores/trial-ends' }).then((r) => r.json());
    expect((await store()).store.status).toBe('active');

    t.clock.advance(14 * DAY + 1000);
    expect((await view(s.cookie)).body.subscription.status).toBe('suspended');
    expect((await store()).store).toMatchObject({
      status: 'paused',
      ordering: { enabled: false, reason: 'store_paused' },
    });
  });
});

describe('subscribing', () => {
  it('starts a Stripe subscription from the trial, with the plan price for the period', async () => {
    const s = await shop('trial-buy');
    await call('POST', `${SUB}/trial`, `${SUB}/trial`, s.cookie, { plan_id: 'pro' });

    const key = idemKey();
    const res = await buy(s.cookie, 'starter', 3, key);
    expect(res.status).toBe(201);
    expect(Object.keys(res.body)).toEqual(['checkout_url']);
    expect(res.body.checkout_url).toContain('/dev/fake-checkout/');
    expect(JSON.stringify(res.body)).not.toMatch(LEGACY_TERMS);
    // The same Idempotency-Key returns the same page.
    expect((await buy(s.cookie, 'starter', 3, key)).body.checkout_url).toBe(res.body.checkout_url);

    // What Stripe is asked for: the plan price of the period, on the vendor's customer.
    const session = (res.body.checkout_url as string).split('/').pop() as string;
    const req = fake().subscriptionRequestOf(session);
    const [customer] = await t.db
      .select()
      .from(core.billingCustomers)
      .where(eq(core.billingCustomers.vendorId, s.vendorId));
    expect(req).toMatchObject({
      vendorId: s.vendorId,
      planId: 'starter',
      planName: 'Starter',
      months: 3,
      amount: 2565,
      currency: 'USD',
      customerId: customer?.stripeCustomerId,
    });
    expect(new Date(req?.expiresAt as Date).getTime() - t.clock.now().getTime()).toBe(3_600_000);
    // Nothing changes until Stripe says it was paid: still the free trial.
    expect((await view(s.cookie)).body).toMatchObject({
      subscription: { plan_id: 'pro', status: 'trialing', managed: false },
      actions: ['subscribe'],
    });

    const started = fake().activateSubscription(session);
    await deliver(started.events);
    const now = t.clock.now();
    expect(await subRow(s.vendorId)).toMatchObject({
      planId: 'starter',
      status: 'active',
      billingMonths: 3,
      trialEndsAt: null,
      cancelAtPeriodEnd: false,
      stripeSubscriptionId: started.subscriptionId,
      currentPeriodStart: now,
      currentPeriodEnd: addMonths(now, 3),
      graceEndsAt: null,
    });
    const v = (await view(s.cookie)).body;
    expect(v.subscription).toMatchObject({
      plan_id: 'starter',
      status: 'active',
      trial: false,
      managed: true,
      billing_months: 3,
      current_period_end: at(addMonths(now, 3).getTime()),
    });
    expect(v.actions).toEqual(['manage']);
    expect(v.usage.agent_turns.limit).toBe(300);
    expect((await notifications(s.vendorId)).map((n) => n.data.reason)).toContain('started');

    // The history has the invoice, with Stripe's hosted page and PDF.
    const list = await call('GET', PAYMENTS, PAYMENTS, s.cookie);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      status: 'paid',
      plan_id: 'starter',
      months: 3,
      list_price: { amount: 2565, currency: 'USD' },
      amount: { amount: 2565, currency: 'USD' },
      covers: { from: at(now.getTime()), to: at(addMonths(now, 3).getTime()) },
      invoice_url: expect.stringMatching(/^https:\/\//),
      invoice_pdf: expect.stringMatching(/^https:\/\//),
    });
    const one = await call(
      'GET',
      `${PAYMENTS}/{id}`,
      `${PAYMENTS}/${list.body.data[0].id}`,
      s.cookie,
    );
    expect(one.body.id).toBe(list.body.data[0].id);

    // A running subscription is changed in the portal, not bought a second time.
    const second = await buy(s.cookie, 'pro', 1);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('ALREADY_SUBSCRIBED');
  });

  it('answers 503 when Stripe fails, and 422 for a wrong period or plan', async () => {
    const s = await shop('stripe-down');
    fake().failNext = true;
    const down = await buy(s.cookie, 'pro', 1);
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('PAYMENT_UNAVAILABLE');
    expect((await buy(s.cookie, 'pro', 6)).status).toBe(422);
    expect((await buy(s.cookie, 'gold', 1)).status).toBe(422);
  });

  it('handles each event once: a replay changes nothing', async () => {
    const s = await shop('replay');
    const started = await subscribe(s, 'pro', 1);
    const before = await subRow(s.vendorId);

    // The same events again (Stripe retries): duplicates.
    for (const e of started.events)
      expect(await handleStripeEvent(t.ctx, e, 'fake')).toBe('duplicate');
    // The same invoice under a new event id: still one history row, the period does not move.
    const paid = started.events[1] as FakeEvent;
    expect(await handleStripeEvent(t.ctx, { ...paid, id: 'evt_again' }, 'fake')).toBe('processed');
    expect(await invoices(s.vendorId)).toHaveLength(1);
    expect((await subRow(s.vendorId))?.currentPeriodEnd).toEqual(before?.currentPeriodEnd);
    expect(
      (await notifications(s.vendorId)).filter((n) => n.data.reason === 'started'),
    ).toHaveLength(1);
  });

  it('refuses an invoice or a subscription whose price is not a plan price', async () => {
    const s = await shop('mismatch');
    const started = await subscribe(s, 'pro', 1);
    const sub = fake().subscriptionOf(started.subscriptionId);
    const base = {
      customer: sub.customer,
      subscription: sub.id,
      metadata: sub.metadata,
      periodStart: sub.periodEnd,
      periodEnd: addMonths(sub.periodEnd, 1),
      paid: true,
      at: t.clock.now(),
    };
    const before = await subRow(s.vendorId);

    // 1 USD instead of 29 USD, and 29 EUR instead of 29 USD.
    await deliver([
      event(
        'invoice.paid',
        invoiceObject({ ...base, id: 'in_cheap', subtotal: 100, amountPaid: 100, currency: 'USD' }),
      ),
      event(
        'invoice.paid',
        invoiceObject({ ...base, id: 'in_eur', subtotal: 2900, amountPaid: 2900, currency: 'EUR' }),
      ),
      event(
        'customer.subscription.updated',
        subscriptionObject({
          ...sub,
          amount: 100,
          periodStart: base.periodStart,
          periodEnd: base.periodEnd,
        }),
      ),
    ]);
    expect(await invoices(s.vendorId)).toHaveLength(1); // only the real first invoice
    expect(await subRow(s.vendorId)).toEqual(before);
    expect(await audits(s.vendorId, 'subscription.billing_mismatch')).toHaveLength(3);
  });

  it('records a discounted invoice at the plan price, with what was charged', async () => {
    const s = await shop('promo');
    const started = await subscribe(s, 'pro', 1);
    const sub = fake().subscriptionOf(started.subscriptionId);
    const next = addMonths(sub.periodEnd, 1);
    // A promotion code halves the invoice: the price of the plan is the subtotal, 50 % is what is charged.
    await deliver([
      event(
        'invoice.paid',
        invoiceObject({
          id: 'in_promo',
          customer: sub.customer,
          subscription: sub.id,
          metadata: sub.metadata,
          subtotal: 2900,
          amountPaid: 1450,
          currency: 'USD',
          periodStart: sub.periodEnd,
          periodEnd: next,
          paid: true,
          at: t.clock.now(),
        }),
      ),
    ]);
    const [row] = await invoices(s.vendorId);
    expect(row).toMatchObject({ stripeInvoiceId: 'in_promo', subtotal: 2900, amount: 1450 });
    expect((await subRow(s.vendorId))?.currentPeriodEnd).toEqual(next);
  });

  it('lists invoices newest first, and no one else can read them', async () => {
    const s = await shop('history');
    const started = await subscribe(s, 'pro', 1);
    t.clock.advance(1000);
    await deliver(fake().renewSubscription(started.subscriptionId));
    const all = await invoices(s.vendorId);
    expect(all).toHaveLength(2);

    const first = await call('GET', PAYMENTS, `${PAYMENTS}?limit=1`, s.cookie);
    expect(first.body.data.map((i: { id: string }) => i.id)).toEqual([all[0]?.id]);
    const next = await call(
      'GET',
      PAYMENTS,
      `${PAYMENTS}?cursor=${first.body.next_cursor}`,
      s.cookie,
    );
    expect(next.body.data.map((i: { id: string }) => i.id)).toEqual([all[1]?.id]);

    const other = await shop('history-other');
    const res = await call('GET', `${PAYMENTS}/{id}`, `${PAYMENTS}/${all[0]?.id}`, other.cookie);
    expect(res.status).toBe(404);
  });
});

describe('failed payment', () => {
  it('goes to grace, keeps the paid period, and recovers when Stripe collects the invoice', async () => {
    const s = await shop('dunning');
    const started = await subscribe(s, 'pro', 1);
    const end = (await subRow(s.vendorId))?.currentPeriodEnd as Date;

    moveTo(end, 3_600_000); // the renewal: the card is declined
    await deliver(fake().failInvoice(started.subscriptionId));
    // Stripe already shows the next period on the subscription; core keeps the paid one and counts the grace from it.
    const graceEnd = new Date(end.getTime() + 7 * DAY);
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'grace',
      currentPeriodEnd: end,
      graceEndsAt: graceEnd,
    });
    const cookie = await relogin(s);
    const v = (await view(cookie)).body;
    expect(v.subscription).toMatchObject({
      status: 'grace',
      grace_ends_at: at(graceEnd.getTime()),
    });
    expect(v.actions).toEqual(['manage']);
    let rows = await invoices(s.vendorId);
    expect(rows.map((r) => r.status)).toEqual(['failed', 'paid']);
    expect((await call('GET', PAYMENTS, PAYMENTS, cookie)).body.data[0].status).toBe('failed');

    // Stripe retries and the card is declined again: the grace period does not move.
    moveTo(end, 2 * DAY);
    await deliver(fake().failInvoice(started.subscriptionId));
    expect((await subRow(s.vendorId))?.graceEndsAt).toEqual(graceEnd);
    expect(await invoices(s.vendorId)).toHaveLength(2);

    // The vendor fixes the card in the portal: Stripe collects the same invoice.
    await deliver(fake().renewSubscription(started.subscriptionId));
    const next = addMonths(end, 1);
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'active',
      currentPeriodEnd: next,
      graceEndsAt: null,
    });
    rows = await invoices(s.vendorId);
    expect(rows.map((r) => r.status)).toEqual(['paid', 'paid']);
    expect((await view(await relogin(s))).body.subscription).toMatchObject({
      status: 'active',
      grace_ends_at: null,
    });
  });

  it('suspends when the grace period passes, and when Stripe ends the subscription', async () => {
    const s = await shop('dunning-end');
    const started = await subscribe(s, 'pro', 1);
    const end = (await subRow(s.vendorId))?.currentPeriodEnd as Date;
    moveTo(end, 3_600_000);
    await deliver(fake().failInvoice(started.subscriptionId));
    moveTo(end, 7 * DAY + 3_600_000);
    let cookie = await relogin(s);
    expect((await view(cookie)).body.subscription.status).toBe('suspended');
    await runSubscriptionJob(t.ctx);
    expect(await subRow(s.vendorId)).toMatchObject({ status: 'suspended' });

    // Stripe gives up (unpaid or cancelled): the subscription ends.
    await deliver(fake().endSubscription(started.subscriptionId));
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'suspended',
      cancelAtPeriodEnd: false,
    });
    const v = (await view(cookie)).body;
    expect(v.actions).toEqual(['manage', 'subscribe']);
    const store = await t.app.inject({
      url: '/internal/v1/stores/dunning-end/vendor',
      headers: { authorization: 'Bearer test-service-token' },
    });
    expect(store.json().store_status).toBe('paused');

    // A new subscription brings the shop back.
    await subscribe({ cookie }, 'starter', 1);
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'active',
      planId: 'starter',
      graceEndsAt: null,
    });
    const open = await t.app.inject({
      url: '/internal/v1/stores/dunning-end/vendor',
      headers: { authorization: 'Bearer test-service-token' },
    });
    expect(open.json().store_status).toBe('active');
  });
});

describe('cancellation', () => {
  it('keeps serving until the period ends, then suspends; the vendor can subscribe again', async () => {
    const s = await shop('cancel');
    const started = await subscribe(s, 'pro', 1);
    const end = (await subRow(s.vendorId))?.currentPeriodEnd as Date;

    // The vendor cancels in the portal.
    await deliver(fake().setCancelAtPeriodEnd(started.subscriptionId));
    expect(await subRow(s.vendorId)).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect((await view(s.cookie)).body.subscription).toMatchObject({
      status: 'active',
      cancel_at_period_end: true,
      current_period_end: at(end.getTime()),
    });
    // Nothing renews it: the reminders come, which they do not for a subscription that renews.
    moveTo(end, -2 * DAY);
    await runSubscriptionJob(t.ctx);
    const reminders = async () =>
      (await notifications(s.vendorId)).filter((n) => n.data.reason === 'reminder');
    expect((await reminders()).map((n) => n.data.days_left)).toEqual([3]);

    // The portal "keep my plan" undoes it.
    await deliver(fake().setCancelAtPeriodEnd(started.subscriptionId, false));
    expect((await subRow(s.vendorId))?.cancelAtPeriodEnd).toBe(false);
    await deliver(fake().setCancelAtPeriodEnd(started.subscriptionId, true));

    // The period ends: Stripe deletes the subscription.
    t.clock.advance(3 * DAY);
    await deliver(fake().endSubscription(started.subscriptionId));
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'suspended',
      cancelAtPeriodEnd: false,
    });
    expect((await view(s.cookie)).body.actions).toEqual(['manage', 'subscribe']);

    const again = await subscribe(s, 'business', 3);
    expect(again.subscriptionId).not.toBe(started.subscriptionId);
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'active',
      planId: 'business',
      billingMonths: 3,
      stripeSubscriptionId: again.subscriptionId,
    });
  });

  it('does not remind a subscription that renews by itself', async () => {
    const s = await shop('no-reminder');
    await subscribe(s, 'pro', 1);
    moveTo((await subRow(s.vendorId))?.currentPeriodEnd as Date, -2 * DAY);
    await runSubscriptionJob(t.ctx);
    expect((await notifications(s.vendorId)).filter((n) => n.data.reason === 'reminder')).toEqual(
      [],
    );
  });
});

describe('customer portal', () => {
  it('needs a step-up and a billing account, and returns the Stripe URL', async () => {
    const s = await shop('portal');
    const noStep = await call('POST', PORTAL, PORTAL, s.cookie);
    expect(noStep.status).toBe(403);
    expect(noStep.body.code).toBe('STEP_UP_REQUIRED');

    await stepUp(s.cookie);
    const none = await call('POST', PORTAL, PORTAL, s.cookie);
    expect(none.status).toBe(404); // no customer before the first Checkout

    await subscribe(s, 'pro', 1);
    const [customer] = await t.db
      .select()
      .from(core.billingCustomers)
      .where(eq(core.billingCustomers.vendorId, s.vendorId));
    const res = await call('POST', PORTAL, PORTAL, s.cookie);
    expect(res.status).toBe(200);
    expect(res.body.url).toContain(customer?.stripeCustomerId);
    expect(fake().portalSessions.at(-1)).toEqual({
      customerId: customer?.stripeCustomerId,
      returnUrl: 'http://localhost:3000/app/billing',
    });

    fake().failNextPortal = true;
    const down = await call('POST', PORTAL, PORTAL, s.cookie);
    expect(down.status).toBe(503);
  });

  it('is used by one customer for every purchase of the vendor', async () => {
    const s = await shop('one-customer');
    await buy(s.cookie, 'pro', 1);
    await buy(s.cookie, 'pro', 3);
    const rows = await t.db
      .select()
      .from(core.billingCustomers)
      .where(eq(core.billingCustomers.vendorId, s.vendorId));
    expect(rows).toHaveLength(1);
  });
});

describe('reconciler', () => {
  /** The paid vendor, one month later: Stripe has acted and every webhook was lost. */
  async function lapsed(slug: string) {
    const s = await shop(slug);
    const started = await subscribe(s, 'pro', 1);
    const end = (await subRow(s.vendorId))?.currentPeriodEnd as Date;
    moveTo(end, 3_600_000);
    return { s, started, end };
  }

  it('heals a missed renewal', async () => {
    const { s, started, end } = await lapsed('heal-renew');
    fake().renewSubscription(started.subscriptionId); // events dropped
    expect(await reconcileSubscriptions(t.ctx)).toMatchObject({ healed: 1 });
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'active',
      currentPeriodEnd: addMonths(end, 1),
    });
    // Healed: not looked at again.
    expect(await reconcileSubscriptions(t.ctx)).toMatchObject({ healed: 0 });
  });

  it('heals a missed payment failure and a missed end', async () => {
    const failed = await lapsed('heal-fail');
    fake().failInvoice(failed.started.subscriptionId);
    expect(await reconcileSubscriptions(t.ctx)).toMatchObject({ healed: 1 });
    expect(await subRow(failed.s.vendorId)).toMatchObject({
      status: 'grace',
      currentPeriodEnd: failed.end,
      graceEndsAt: new Date(failed.end.getTime() + 7 * DAY),
    });

    const ended = await lapsed('heal-end');
    fake().endSubscription(ended.started.subscriptionId);
    await reconcileSubscriptions(t.ctx);
    expect(await subRow(ended.s.vendorId)).toMatchObject({ status: 'suspended' });
  });

  it('leaves alone a subscription whose period ended more than a day ago, and a healthy one', async () => {
    const { s, started, end } = await lapsed('heal-late');
    fake().renewSubscription(started.subscriptionId);
    t.clock.advance(2 * DAY);
    await reconcileSubscriptions(t.ctx);
    expect((await subRow(s.vendorId))?.currentPeriodEnd).toEqual(end);
  });
});

describe('status job', () => {
  it('reminds before the end, then moves to grace, then suspends; a subscription reopens the shop', async () => {
    const s = await shop('lapse', { plan: 'pro', endsInDays: 2 });
    expect(await runSubscriptionJob(t.ctx)).toMatchObject({ reminded: expect.any(Number) });
    const reminders = async () =>
      (await notifications(s.vendorId)).filter((n) => n.data.reason === 'reminder');
    expect((await reminders()).map((n) => n.data.days_left)).toEqual([3]);
    await runSubscriptionJob(t.ctx);
    expect(await reminders()).toHaveLength(1); // once per threshold

    t.clock.advance(1.5 * DAY);
    await runSubscriptionJob(t.ctx);
    expect((await reminders()).map((n) => n.data.days_left)).toEqual([3, 1]);

    t.clock.advance(1 * DAY);
    await runSubscriptionJob(t.ctx);
    expect(await subRow(s.vendorId)).toMatchObject({ status: 'grace' });
    let v = (await view(s.cookie)).body;
    expect(v.subscription.status).toBe('grace');
    expect(v.subscription.grace_ends_at).not.toBeNull();
    expect(v.actions).toEqual(['subscribe']);

    t.clock.advance(7 * DAY);
    await runSubscriptionJob(t.ctx);
    expect(await subRow(s.vendorId)).toMatchObject({ status: 'suspended' });
    v = (await view(s.cookie)).body;
    expect(v.actions).toEqual(['subscribe']);
    const store = await t.app.inject({
      url: '/internal/v1/stores/lapse/vendor',
      headers: { authorization: 'Bearer test-service-token' },
    });
    expect(store.json().store_status).toBe('paused');

    // Any plan, from now.
    await subscribe(s, 'starter', 1);
    expect(await subRow(s.vendorId)).toMatchObject({
      status: 'active',
      planId: 'starter',
      graceEndsAt: null,
      currentPeriodStart: t.clock.now(),
    });
    const open = await t.app.inject({
      url: '/internal/v1/stores/lapse/vendor',
      headers: { authorization: 'Bearer test-service-token' },
    });
    expect(open.json().store_status).toBe('active');
  });
});
