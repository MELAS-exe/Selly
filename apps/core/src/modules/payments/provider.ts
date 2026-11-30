// The seam between Selly and Stripe (design.md section 3). StripePaymentProvider (stripe.ts) talks to Stripe with the
// official SDK. FakePaymentProvider (fake.ts) simulates it in memory for development and tests.

export interface CheckoutRequest {
  kind: 'order';
  /** Our payments.id: sent as client_reference_id and in the metadata. */
  reference: string;
  /** Integer minor units. */
  amount: number;
  /** ISO 4217, upper case. */
  currency: string;
  description: string;
  /** Destination charge target (orders only). */
  connectedAccountId?: string | undefined;
  applicationFeeAmount?: number | undefined;
  customerEmail?: string | undefined;
  successUrl: string;
  cancelUrl: string;
  /** Stripe allows 30 minutes to 24 hours after creation: the provider clamps. */
  expiresAt: Date;
}

export interface CheckoutCreated {
  sessionId: string;
  url: string;
  expiresAt: Date;
}

export interface CheckoutLookup {
  status: 'open' | 'paid' | 'expired';
  paymentIntentId?: string | undefined;
  /** What Stripe says was charged. Settlement refuses a payment that does not match our row. */
  amount?: number | undefined;
  currency?: string | undefined;
}

/** A Checkout Session in `subscription` mode: Selly plan, billed every `months` months. */
export interface SubscriptionCheckoutRequest {
  /** Unique per call: makes a retried Stripe request return the same session. */
  reference: string;
  vendorId: string;
  planId: string;
  planName: string;
  months: 1 | 3 | 12 | number;
  /** The plan's price for one billing period, integer minor units. */
  amount: number;
  /** ISO 4217, upper case. */
  currency: string;
  customerId: string;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
}

export type RemoteSubscriptionStatus =
  | 'incomplete'
  | 'incomplete_expired'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'unpaid'
  | 'paused';

/** What core reads of a Stripe Subscription. */
export interface SubscriptionSnapshot {
  id: string;
  customerId: string | undefined;
  status: RemoteSubscriptionStatus;
  /** The recurring price of the first item: what the vendor is billed each period. */
  amount: number | undefined;
  currency: string | undefined;
  interval: 'month' | 'year' | undefined;
  intervalCount: number | undefined;
  currentPeriodStart: Date | undefined;
  currentPeriodEnd: Date | undefined;
  cancelAtPeriodEnd: boolean;
  endedAt: Date | undefined;
  metadata: Record<string, string>;
}

export interface AccountStatus {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  requirementsDue: string[];
}

/** The part of a Stripe Event that core reads. */
export interface StripeEventLike {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

export interface PaymentProvider {
  /** What is stored in payments.provider. */
  readonly name: 'stripe' | 'fake';
  createCheckout(r: CheckoutRequest): Promise<CheckoutCreated>;
  lookupCheckout(sessionId: string): Promise<CheckoutLookup>;
  /** Ends an open session so it can no longer be paid. Resolves quietly when it already ended. */
  expireCheckout(sessionId: string): Promise<void>;

  // Billing: Selly's own plans as Stripe subscriptions on the platform account
  /** The vendor's Stripe Customer. `existingId` is the one core already stored, if any. */
  ensureCustomer(v: {
    vendorId: string;
    email?: string | undefined;
    existingId?: string | undefined;
  }): Promise<{ customerId: string }>;
  createSubscriptionCheckout(r: SubscriptionCheckoutRequest): Promise<CheckoutCreated>;
  retrieveSubscription(subscriptionId: string): Promise<SubscriptionSnapshot>;
  /** The Stripe Customer Portal: payment method, invoices, plan change and cancellation. */
  createPortalSession(r: { customerId: string; returnUrl: string }): Promise<{ url: string }>;

  // Connect
  createConnectedAccount(v: {
    vendorId: string;
    email: string;
    country?: string | undefined;
  }): Promise<{ accountId: string }>;
  accountOnboardingLink(
    accountId: string,
    returnUrl: string,
    refreshUrl: string,
  ): Promise<{ url: string }>;
  accountStatus(accountId: string): Promise<AccountStatus>;
  accountDashboardLink(accountId: string): Promise<{ url: string }>;

  // Webhooks
  /** Throws WebhookSignatureError when the signature does not match. */
  parseWebhook(rawBody: Buffer, signature: string | undefined): StripeEventLike;
}

export class WebhookSignatureError extends Error {}

/** Stripe: 30 minutes to 24 hours after creation. A small margin on both sides absorbs clock differences. */
export const MIN_CHECKOUT_MS = 30 * 60_000 + 30_000;
export const MAX_CHECKOUT_MS = 24 * 3_600_000 - 60_000;

export function clampExpiry(requested: Date, now: Date): Date {
  const t = Math.min(
    Math.max(requested.getTime(), now.getTime() + MIN_CHECKOUT_MS),
    now.getTime() + MAX_CHECKOUT_MS,
  );
  // Stripe takes whole seconds.
  return new Date(Math.floor(t / 1000) * 1000);
}
