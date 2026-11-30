import { randomBytes } from 'node:crypto';
import {
  type AccountStatus,
  type CheckoutCreated,
  type CheckoutLookup,
  type CheckoutRequest,
  clampExpiry,
  type PaymentProvider,
  type StripeEventLike,
  WebhookSignatureError,
} from './provider';

interface FakeSession {
  request: CheckoutRequest;
  expiresAt: Date;
  paid: boolean;
  expired: boolean;
  paymentIntentId: string;
}

/**
 * Stripe in memory, for development and tests: no network. A checkout "page" is `${APP_BASE_URL}/dev/fake-checkout/<id>`;
 * markPaid() simulates the customer paying. Every vendor counts as fully onboarded. Never use in production.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'fake' as const;
  private readonly sessions = new Map<string, FakeSession>();
  /** Test switch: the next createCheckout fails like an unreachable Stripe. */
  failNext = false;

  constructor(
    private readonly appBaseUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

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

  /** The request core made for a session, as Stripe would have received it. */
  requestOf(sessionId: string): CheckoutRequest | null {
    return this.sessions.get(sessionId)?.request ?? null;
  }
}
