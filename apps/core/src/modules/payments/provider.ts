// The seam between Selly and Stripe (design.md section 3). StripePaymentProvider (stripe.ts) talks to Stripe with the
// official SDK. FakePaymentProvider (fake.ts) simulates it in memory for development and tests.

export interface CheckoutRequest {
  kind: 'order' | 'subscription';
  /** Our payments.id or subscription_payments.id: sent as client_reference_id and in the metadata. */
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
