import { randomBytes } from 'node:crypto';
import { FakeBilling, type FakeEvent, type FakeSubscription } from './fake-billing';
import {
  type AccountStatus,
  type CheckoutCreated,
  type CheckoutLookup,
  type CheckoutRequest,
  clampExpiry,
  type PaymentProvider,
  type StripeEventLike,
  type SubscriptionCheckoutRequest,
  type SubscriptionSnapshot,
  WebhookSignatureError,
} from './provider';
import { parseSubscription } from './subscription-shapes';

export type { FakeEvent };

interface FakeSession {
  request: CheckoutRequest;
  expiresAt: Date;
  paid: boolean;
  expired: boolean;
  paymentIntentId: string;
}

interface FakeSubSession {
  request: SubscriptionCheckoutRequest;
  expiresAt: Date;
  expired: boolean;
  subscriptionId: string | null;
}

/**
 * Stripe in memory, for development and tests: no network. A checkout "page" is `${APP_BASE_URL}/dev/fake-checkout/<id>`;
 * markPaid() simulates the customer paying. Every vendor counts as fully onboarded. Never use in production.
 *
 * Billing: createSubscriptionCheckout() makes a subscription session. activateSubscription(), renewSubscription(),
 * failInvoice(), setCancelAtPeriodEnd() and endSubscription() change the fake Stripe state and return the webhook
 * events Stripe would send, for the caller to feed to handleStripeEvent (the dev route does so).
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'fake' as const;
  private readonly sessions = new Map<string, FakeSession>();
  private readonly subSessions = new Map<string, FakeSubSession>();
  private readonly customers = new Map<string, string>();
  private readonly billing: FakeBilling;
  /** Test switch: the next createCheckout fails like an unreachable Stripe. */
  failNext = false;
  /** Test switch: the next createPortalSession fails like an unreachable Stripe. */
  failNextPortal = false;
  /** Every portal session made, newest last. */
  readonly portalSessions: { customerId: string; returnUrl: string }[] = [];

  constructor(
    private readonly appBaseUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.billing = new FakeBilling(now, 'fake');
  }

  // ------------------------------------------------------------------------------------ billing

  async ensureCustomer(v: { vendorId: string; existingId?: string | undefined }) {
    if (v.existingId) return { customerId: v.existingId };
    const known = this.customers.get(v.vendorId);
    if (known) return { customerId: known };
    const customerId = `cus_fake_${randomBytes(8).toString('hex')}`;
    this.customers.set(v.vendorId, customerId);
    return { customerId };
  }

  async createSubscriptionCheckout(r: SubscriptionCheckoutRequest): Promise<CheckoutCreated> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('fake payment provider is offline');
    }
    const sessionId = `cs_fake_${randomBytes(12).toString('hex')}`;
    const expiresAt = clampExpiry(r.expiresAt, this.now());
    this.subSessions.set(sessionId, {
      request: r,
      expiresAt,
      expired: false,
      subscriptionId: null,
    });
    return { sessionId, url: `${this.appBaseUrl}/dev/fake-checkout/${sessionId}`, expiresAt };
  }

  async retrieveSubscription(subscriptionId: string): Promise<SubscriptionSnapshot> {
    return parseSubscription(this.billing.object(subscriptionId));
  }

  async createPortalSession(r: { customerId: string; returnUrl: string }) {
    if (this.failNextPortal) {
      this.failNextPortal = false;
      throw new Error('fake payment provider is offline');
    }
    this.portalSessions.push(r);
    return { url: `${this.appBaseUrl}/dev/fake-portal/${r.customerId}` };
  }

  /** The vendor pays a subscription session: a subscription starts, its first invoice is paid. */
  activateSubscription(sessionId: string): {
    subscriptionId: string;
    invoiceId: string;
    events: FakeEvent[];
  } {
    const ss = this.subSessions.get(sessionId);
    if (!ss) throw new Error(`unknown fake subscription session ${sessionId}`);
    // The page can be submitted twice: the second time nothing happens.
    if (ss.subscriptionId) return { subscriptionId: ss.subscriptionId, invoiceId: '', events: [] };
    const r = ss.request;
    const started = this.billing.start({
      sessionId,
      customer: r.customerId,
      vendorId: r.vendorId,
      planId: r.planId,
      months: r.months,
      amount: r.amount,
      currency: r.currency,
    });
    ss.subscriptionId = started.subscriptionId;
    return started;
  }

  /** The next period is billed and paid (or the open failed invoice gets paid). */
  renewSubscription(subscriptionId: string): FakeEvent[] {
    return this.billing.renew(subscriptionId);
  }

  /** The next period is billed and the card is declined: past_due, Stripe retries. */
  failInvoice(subscriptionId: string): FakeEvent[] {
    return this.billing.fail(subscriptionId);
  }

  /** The vendor cancels (or resumes) in the portal: the subscription stops at the end of the period. */
  setCancelAtPeriodEnd(subscriptionId: string, cancel = true): FakeEvent[] {
    return this.billing.setCancelAtPeriodEnd(subscriptionId, cancel);
  }

  /** The subscription ends (the period ended after a cancellation, or Stripe gave up on payment). */
  endSubscription(subscriptionId: string): FakeEvent[] {
    return this.billing.end(subscriptionId);
  }

  /** Test: the fake Stripe state of a subscription, without any event. */
  subscriptionOf(subscriptionId: string): Readonly<FakeSubscription> {
    return this.billing.get(subscriptionId);
  }
  async createCheckout(r: CheckoutRequest): Promise<CheckoutCreated> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('fake payment provider is offline');
    }
    const sessionId = `cs_fake_${randomBytes(12).toString('hex')}`;
    const expiresAt = clampExpiry(r.expiresAt, this.now());
    this.sessions.set(sessionId, {
      request: r,
      expiresAt,
      paid: false,
      expired: false,
      paymentIntentId: `pi_fake_${randomBytes(8).toString('hex')}`,
    });
    return { sessionId, url: `${this.appBaseUrl}/dev/fake-checkout/${sessionId}`, expiresAt };
  }

  async lookupCheckout(sessionId: string): Promise<CheckoutLookup> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`unknown fake session ${sessionId}`);
    if (s.paid)
      return {
        status: 'paid',
        paymentIntentId: s.paymentIntentId,
        amount: s.request.amount,
        currency: s.request.currency,
      };
    return { status: s.expired || this.now() >= s.expiresAt ? 'expired' : 'open' };
  }

  async expireCheckout(sessionId: string): Promise<void> {
    const sub = this.subSessions.get(sessionId);
    if (sub && !sub.subscriptionId) sub.expired = true;
    const s = this.sessions.get(sessionId);
    if (s && !s.paid) s.expired = true;
  }

  async createConnectedAccount(v: { vendorId: string }) {
    return { accountId: `acct_fake_${v.vendorId.replace(/-/g, '').slice(0, 16)}` };
  }

  async accountOnboardingLink(accountId: string, returnUrl: string) {
    return {
      url: `${this.appBaseUrl}/dev/fake-onboarding/${accountId}?return=${encodeURIComponent(returnUrl)}`,
    };
  }

  async accountStatus(): Promise<AccountStatus> {
    return {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
    };
  }

  async accountDashboardLink(accountId: string) {
    return { url: `${this.appBaseUrl}/dev/fake-dashboard/${accountId}` };
  }

  parseWebhook(_rawBody: Buffer, _signature: string | undefined): StripeEventLike {
    throw new WebhookSignatureError('The fake payment provider has no webhooks.');
  }

  // ------------------------------------------------------------------ test and demo helpers

  /** The customer pays this session. It stays payable after it expired, like a payer who was already on the page. */
  markPaid(sessionId: string): { paymentIntentId: string } {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`unknown fake session ${sessionId}`);
    s.paid = true;
    return { paymentIntentId: s.paymentIntentId };
  }

  /** What the fake checkout page shows, or null for an unknown session. */
  session(sessionId: string) {
    const sub = this.subSessions.get(sessionId);
    if (sub) {
      const r = sub.request;
      return {
        session_id: sessionId,
        kind: 'subscription' as const,
        reference: r.vendorId,
        amount: r.amount,
        currency: r.currency,
        description: `Selly ${r.planName}, ${r.months} ${r.months === 1 ? 'month' : 'months'}`,
        status: sub.subscriptionId
          ? 'paid'
          : sub.expired || this.now() >= sub.expiresAt
            ? 'expired'
            : 'open',
        expires_at: sub.expiresAt.toISOString(),
        success_url: r.successUrl,
        cancel_url: r.cancelUrl,
        application_fee_amount: 0,
        connected_account_id: null,
      };
    }
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return {
      session_id: sessionId,
      kind: s.request.kind,
      reference: s.request.reference,
      amount: s.request.amount,
      currency: s.request.currency,
      description: s.request.description,
      status: s.paid ? 'paid' : s.expired || this.now() >= s.expiresAt ? 'expired' : 'open',
      expires_at: s.expiresAt.toISOString(),
      success_url: s.request.successUrl,
      cancel_url: s.request.cancelUrl,
      application_fee_amount: s.request.applicationFeeAmount ?? 0,
      connected_account_id: s.request.connectedAccountId ?? null,
    };
  }

  /** The request core made for a subscription session, as Stripe would have received it. */
  subscriptionRequestOf(sessionId: string): SubscriptionCheckoutRequest | null {
    return this.subSessions.get(sessionId)?.request ?? null;
  }

  /** The request core made for a session, as Stripe would have received it. */
  requestOf(sessionId: string): CheckoutRequest | null {
    return this.sessions.get(sessionId)?.request ?? null;
  }
}
