// Stripe Billing in memory: subscriptions that start, renew, fail, get cancelled and end, and the webhook events
// Stripe would send for each step. Shared by FakePaymentProvider (dev mode, demo, tests) and the Stripe SDK stand-in
// of the tests (test-helpers.ts). Never use in production.
import { randomBytes } from 'node:crypto';
import { addMonths } from '../../util';
import { invoiceObject, type SubscriptionShape, subscriptionObject } from './subscription-shapes';

export interface FakeSubscription extends SubscriptionShape {
  planId: string;
  /** An invoice that failed and is still open: paying it recovers the subscription. */
  openInvoice: { id: string; at: Date } | null;
}

/** A Stripe event as the webhook handler receives it. */
export interface FakeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

export class FakeBilling {
  readonly subscriptions = new Map<string, FakeSubscription>();
  private seq = 0;

  constructor(
    private readonly now: () => Date,
    private readonly prefix: string,
  ) {}

  get(id: string): FakeSubscription {
    const s = this.subscriptions.get(id);
    if (!s)
      throw Object.assign(new Error(`No such subscription: ${id}`), { code: 'resource_missing' });
    return s;
  }

  /** The Stripe Subscription object, as `subscriptions.retrieve` returns it. */
  object(id: string) {
    return subscriptionObject(this.get(id));
  }

  private id(kind: string) {
    return `${kind}_${this.prefix}_${randomBytes(6).toString('hex')}`;
  }

  event(type: string, object: Record<string, unknown>): FakeEvent {
    return {
      id: `evt_${this.prefix}_${++this.seq}_${randomBytes(4).toString('hex')}`,
      type,
      data: { object },
    };
  }

  private invoiceEvent(
    type: 'invoice.paid' | 'invoice.payment_failed',
    s: FakeSubscription,
    invoice: { id: string },
  ) {
    return this.event(
      type,
      invoiceObject({
        id: invoice.id,
        customer: s.customer,
        subscription: s.id,
        metadata: s.metadata,
        subtotal: s.amount,
        amountPaid: s.amount,
        currency: s.currency,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        paid: type === 'invoice.paid',
        at: this.now(),
      }),
    );
  }

  private updated(s: FakeSubscription) {
    return this.event('customer.subscription.updated', subscriptionObject(s));
  }

  /** The vendor pays a subscription Checkout Session: the subscription starts and its first invoice is paid. */
  start(r: {
    sessionId: string;
    customer: string;
    vendorId: string;
    planId: string;
    months: number;
    amount: number;
    currency: string;
  }) {
    const start = this.now();
    const id = this.id('sub');
    const s: FakeSubscription = {
      id,
      customer: r.customer,
      status: 'active',
      amount: r.amount,
      currency: r.currency,
      months: r.months,
      planId: r.planId,
      periodStart: start,
      periodEnd: addMonths(start, r.months),
      metadata: {
        kind: 'subscription',
        vendor_id: r.vendorId,
        plan_id: r.planId,
        months: String(r.months),
      },
      openInvoice: null,
    };
    this.subscriptions.set(id, s);
    const invoiceId = this.id('in');
    return {
      subscriptionId: id,
      invoiceId,
      events: [
        this.event('checkout.session.completed', {
          id: r.sessionId,
          object: 'checkout.session',
          mode: 'subscription',
          payment_status: 'paid',
          customer: r.customer,
          subscription: id,
          client_reference_id: r.vendorId,
          amount_total: r.amount,
          currency: r.currency.toLowerCase(),
          metadata: s.metadata,
        }),
        this.invoiceEvent('invoice.paid', s, { id: invoiceId }),
      ],
    };
  }

  /** The next period is billed and paid (or the open failed invoice gets paid). */
  renew(subscriptionId: string): FakeEvent[] {
    const s = this.get(subscriptionId);
    const open = s.openInvoice;
    if (!open) {
      s.periodStart = s.periodEnd;
      s.periodEnd = addMonths(s.periodStart, s.months);
    }
    s.status = 'active';
    s.openInvoice = null;
    return [this.invoiceEvent('invoice.paid', s, open ?? { id: this.id('in') }), this.updated(s)];
  }

  /** The next period is billed and the card is declined: past_due, Stripe retries. */
  fail(subscriptionId: string): FakeEvent[] {
    const s = this.get(subscriptionId);
    if (!s.openInvoice) {
      s.periodStart = s.periodEnd;
      s.periodEnd = addMonths(s.periodStart, s.months);
      s.openInvoice = { id: this.id('in'), at: this.now() };
    }
    s.status = 'past_due';
    return [this.invoiceEvent('invoice.payment_failed', s, s.openInvoice), this.updated(s)];
  }

  /** The vendor cancels (or resumes) in the portal: the subscription stops at the end of the period. */
  setCancelAtPeriodEnd(subscriptionId: string, cancel = true): FakeEvent[] {
    const s = this.get(subscriptionId);
    s.cancelAtPeriodEnd = cancel;
    return [this.updated(s)];
  }

  /** The subscription ends: the period ended after a cancellation, or Stripe gave up on the payment. */
  end(subscriptionId: string): FakeEvent[] {
    const s = this.get(subscriptionId);
    s.status = 'canceled';
    s.endedAt = this.now();
    return [this.event('customer.subscription.deleted', subscriptionObject(s))];
  }
}
