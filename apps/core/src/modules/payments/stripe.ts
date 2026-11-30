// Stripe through the official SDK (design.md section 3). The client is injected so tests run without a network.
import Stripe from 'stripe';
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

/** The calls core makes, so a test can hand in a stand-in. `Stripe` itself satisfies this. */
export interface StripeClient {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
        options?: Stripe.RequestOptions,
      ): Promise<Stripe.Checkout.Session>;
      retrieve(id: string): Promise<Stripe.Checkout.Session>;
      expire(id: string): Promise<unknown>;
    };
  };
  customers: {
    create(
      params: Stripe.CustomerCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<{ id: string }>;
  };
  subscriptions: {
    retrieve(id: string): Promise<Stripe.Subscription>;
  };
  billingPortal: {
    sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): Promise<{ url: string }>;
    };
    configurations: {
      create(params: Stripe.BillingPortal.ConfigurationCreateParams): Promise<{ id: string }>;
    };
  };
  // Connected accounts use the Accounts v2 API: the account has configurations instead of a `type`.
  v2: {
    core: {
      accounts: {
        create(
          params: Stripe.V2.Core.AccountCreateParams,
          options?: Stripe.RequestOptions,
        ): Promise<V2Account>;
        retrieve(id: string, params?: Stripe.V2.Core.AccountRetrieveParams): Promise<V2Account>;
      };
      accountLinks: {
        create(
          params: Stripe.V2.Core.AccountLinkCreateParams,
          options?: Stripe.RequestOptions,
        ): Promise<{ url: string }>;
      };
      accountTokens: {
        create(params: Stripe.V2.Core.AccountTokenCreateParams): Promise<{ id: string }>;
      };
    };
  };
  webhooks: {
    constructEvent(payload: Buffer, header: string, secret: string): Stripe.Event;
  };
  /** Checks and reads a v2 (thin) event. */
  parseEventNotification(
    payload: Buffer,
    header: string,
    secret: string,
  ): Stripe.V2.Core.EventNotification;
}

/** The part of a v2 Account that core reads. */
export type V2Account = Stripe.V2.Core.Account;

/** `include` asks Stripe to fill the parts of a v2 Account that are otherwise returned as null. */
const ACCOUNT_INCLUDE: Array<
  'configuration.merchant' | 'configuration.recipient' | 'requirements'
> = ['configuration.merchant', 'configuration.recipient', 'requirements'];

/**
 * The SDK, reduced to the calls core makes. Account tokens are made with the publishable key when one is set:
 * live mode refuses tokens made with a secret key (a sandbox accepts both).
 */
export const stripeClient = (secretKey: string, publishableKey = ''): StripeClient => {
  const options = { maxNetworkRetries: 2, timeout: 15_000 };
  const sdk = new Stripe(secretKey, options);
  const tokens = publishableKey ? new Stripe(publishableKey, options) : sdk;
  return {
    checkout: sdk.checkout,
    customers: sdk.customers,
    subscriptions: sdk.subscriptions,
    billingPortal: sdk.billingPortal,
    webhooks: sdk.webhooks,
    parseEventNotification: sdk.parseEventNotification.bind(sdk),
    v2: {
      core: {
        accounts: sdk.v2.core.accounts,
        accountLinks: sdk.v2.core.accountLinks,
        accountTokens: tokens.v2.core.accountTokens,
      },
    },
  } as unknown as StripeClient;
};

const asId = (v: string | { id: string } | null | undefined) =>
  typeof v === 'string' ? v : (v?.id ?? undefined);

export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe' as const;

  constructor(
    private readonly client: StripeClient,
    private readonly webhookSecret: string,
    private readonly now: () => Date = () => new Date(),
    // Second endpoint for account events (v2 thin events, or v1 account.updated), which has its own secret.
    private readonly connectWebhookSecret = '',
    // Where the Express dashboard link sends the vendor when it expired (the payouts page).
    private readonly appBaseUrl = '',
  ) {}

  async createCheckout(r: CheckoutRequest): Promise<CheckoutCreated> {
    const expiresAt = clampExpiry(r.expiresAt, this.now());
    const metadata = { kind: r.kind, reference: r.reference };
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      client_reference_id: r.reference,
      metadata,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: r.currency.toLowerCase(),
            unit_amount: r.amount,
            product_data: { name: r.description.slice(0, 250) },
          },
        },
      ],
      success_url: r.successUrl,
      cancel_url: r.cancelUrl,
      expires_at: Math.floor(expiresAt.getTime() / 1000),
      ...(r.customerEmail ? { customer_email: r.customerEmail } : {}),
      payment_intent_data: {
        metadata,
        description: r.description.slice(0, 250),
        ...(r.connectedAccountId
          ? {
              transfer_data: { destination: r.connectedAccountId },
              ...(r.applicationFeeAmount ? { application_fee_amount: r.applicationFeeAmount } : {}),
            }
          : {}),
      },
    };
    // The reference is unique per payment: a retried call cannot create a second session.
    const session = await this.client.checkout.sessions.create(params, {
      idempotencyKey: `checkout-${r.reference}`,
    });
    if (!session.url) throw new Error('Stripe returned a Checkout Session without a url');
    return {
      sessionId: session.id,
      url: session.url,
      expiresAt: session.expires_at ? new Date(session.expires_at * 1000) : expiresAt,
    };
  }

  async lookupCheckout(sessionId: string): Promise<CheckoutLookup> {
    const s = await this.client.checkout.sessions.retrieve(sessionId);
    const base = {
      paymentIntentId: asId(s.payment_intent),
      amount: s.amount_total ?? undefined,
      currency: s.currency?.toUpperCase(),
    };
    if (s.status === 'expired') return { status: 'expired' };
    if (s.status === 'complete' && s.payment_status === 'paid') return { status: 'paid', ...base };
    return { status: 'open' };
  }

  async expireCheckout(sessionId: string): Promise<void> {
    try {
      await this.client.checkout.sessions.expire(sessionId);
    } catch (err) {
      // Already expired or already paid: nothing left to end.
      const e = err as { statusCode?: number; code?: string };
      if (e.statusCode === 400 || e.code === 'resource_missing') return;
      throw err;
    }
  }

  // ------------------------------------------------------------------------------------ billing (Selly's plans)

  async ensureCustomer(v: {
    vendorId: string;
    email?: string | undefined;
    existingId?: string | undefined;
  }) {
    if (v.existingId) return { customerId: v.existingId };
    const customer = await this.client.customers.create(
      { ...(v.email ? { email: v.email } : {}), metadata: { vendor_id: v.vendorId } },
      { idempotencyKey: `customer-${v.vendorId}` },
    );
    return { customerId: customer.id };
  }

  async createSubscriptionCheckout(r: SubscriptionCheckoutRequest): Promise<CheckoutCreated> {
    const expiresAt = clampExpiry(r.expiresAt, this.now());
    const metadata = {
      kind: 'subscription',
      vendor_id: r.vendorId,
      plan_id: r.planId,
      months: String(r.months),
    };
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'subscription',
      customer: r.customerId,
      client_reference_id: r.vendorId,
      metadata,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: r.currency.toLowerCase(),
            unit_amount: r.amount,
            // A year is one yearly period: Stripe caps interval_count at 3 years, but 12 months reads better as a year.
            recurring:
              r.months === 12
                ? { interval: 'year', interval_count: 1 }
                : { interval: 'month', interval_count: r.months },
            product_data: { name: `Selly ${r.planName}`, metadata: { plan_id: r.planId } },
          },
        },
      ],
      subscription_data: { metadata },
      allow_promotion_codes: true,
      success_url: r.successUrl,
      cancel_url: r.cancelUrl,
      expires_at: Math.floor(expiresAt.getTime() / 1000),
    };
    const session = await this.client.checkout.sessions.create(params, {
      idempotencyKey: `sub-checkout-${r.reference}`,
    });
    if (!session.url) throw new Error('Stripe returned a Checkout Session without a url');
    return {
      sessionId: session.id,
      url: session.url,
      expiresAt: session.expires_at ? new Date(session.expires_at * 1000) : expiresAt,
    };
  }

  async retrieveSubscription(subscriptionId: string): Promise<SubscriptionSnapshot> {
    return parseSubscription(await this.client.subscriptions.retrieve(subscriptionId));
  }

  /** The portal configuration core created because the platform had no default one (kept for this process). */
  private portalConfigurationId: string | undefined;

  async createPortalSession(r: { customerId: string; returnUrl: string }) {
    const base = { customer: r.customerId, return_url: r.returnUrl };
    try {
      const s = await this.client.billingPortal.sessions.create({
        ...base,
        ...(this.portalConfigurationId ? { configuration: this.portalConfigurationId } : {}),
      });
      return { url: s.url };
    } catch (err) {
      // Stripe refuses a session while the account has no default portal configuration (it is created once in the
      // Dashboard, or here through the API). Create ours, then retry once.
      if (this.portalConfigurationId || !/configuration/i.test(String((err as Error).message)))
        throw err;
    }
    const configuration = await this.client.billingPortal.configurations.create({
      business_profile: { headline: 'Selly: manage your plan, payment method and invoices' },
      default_return_url: r.returnUrl,
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        customer_update: { enabled: true, allowed_updates: ['email', 'name', 'address', 'tax_id'] },
        subscription_cancel: { enabled: true, mode: 'at_period_end' },
      },
    });
    this.portalConfigurationId = configuration.id;
    const s = await this.client.billingPortal.sessions.create({
      ...base,
      configuration: configuration.id,
    });
    return { url: s.url };
  }

  async createConnectedAccount(v: {
    vendorId: string;
    email: string;
    country?: string | undefined;
  }) {
    // An Express-dashboard account that takes card payments (merchant) and receives transfers (recipient), which
    // destination charges need. Selly collects its fee; Stripe carries the losses and collects the requirements.
    // The contact email goes in an account token: platforms based in France must send it that way, and the
    // recipient configuration needs it.
    const token = await this.client.v2.core.accountTokens.create({ contact_email: v.email });
    const account = await this.client.v2.core.accounts.create(
      {
        account_token: token.id,
        dashboard: 'express',
        ...(v.country ? { identity: { country: v.country.toLowerCase() } } : {}),
        defaults: {
          responsibilities: { fees_collector: 'application', losses_collector: 'stripe' },
        },
        configuration: {
          merchant: { capabilities: { card_payments: { requested: true } } },
          recipient: {
            capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
          },
        },
        metadata: { vendor_id: v.vendorId },
        include: ACCOUNT_INCLUDE,
      },
      { idempotencyKey: `account-${v.vendorId}` },
    );
    return { accountId: account.id };
  }

  async accountOnboardingLink(accountId: string, returnUrl: string, refreshUrl: string) {
    const link = await this.client.v2.core.accountLinks.create({
      account: accountId,
      use_case: {
        type: 'account_onboarding',
        account_onboarding: {
          // Collect what Stripe needs now; the vendor is sent back later if more becomes due.
          collection_options: { fields: 'currently_due' },
          return_url: returnUrl,
          refresh_url: refreshUrl,
        },
      },
    });
    return { url: link.url };
  }

  async accountStatus(accountId: string): Promise<AccountStatus> {
    const a = await this.client.v2.core.accounts.retrieve(accountId, { include: ACCOUNT_INCLUDE });
    return accountStatusOf(a);
  }

  async accountDashboardLink(accountId: string) {
    // v2 replaces the v1 login link with an Account Link of the `account_dashboard` use case.
    const link = await this.client.v2.core.accountLinks.create({
      account: accountId,
      use_case: {
        type: 'account_dashboard',
        account_dashboard: { refresh_url: `${this.appBaseUrl}/app/payouts?refresh=1` },
      },
    });
    return { url: link.url };
  }

  parseWebhook(rawBody: Buffer, signature: string | undefined): StripeEventLike {
    if (!signature) throw new WebhookSignatureError('The Stripe-Signature header is missing.');
    const secrets = [this.webhookSecret, this.connectWebhookSecret].filter(Boolean);
    const thin = isThinEvent(rawBody);
    let last = new Error('no webhook secret is set');
    for (const secret of secrets) {
      try {
        // A v2 (thin) event goes through the SDK's own parser: constructEvent refuses it.
        if (thin)
          return thinEventOf(this.client.parseEventNotification(rawBody, signature, secret));
        return this.client.webhooks.constructEvent(
          rawBody,
          signature,
          secret,
        ) as unknown as StripeEventLike;
      } catch (err) {
        last = err as Error;
      }
    }
    throw new WebhookSignatureError(last.message);
  }
}

/** Is this body a v2 (thin) event? Only a hint for which parser to use: the parser checks the signature. */
function isThinEvent(rawBody: Buffer): boolean {
  try {
    return (
      (JSON.parse(rawBody.toString('utf8')) as { object?: unknown }).object === 'v2.core.event'
    );
  } catch {
    return false;
  }
}

/**
 * A v1 event carries the object in `data.object`. A v2 (thin) event carries only a pointer, `related_object`, so
 * core passes on the object id and reads the current state from Stripe.
 */
function thinEventOf(e: Stripe.V2.Core.EventNotification) {
  // Account events point at the account; a singleton pointer (no id) is not an object core tracks.
  const related = (e as { related_object?: { id?: string } | null }).related_object;
  const id = related?.id;
  return { id: e.id, type: e.type, data: { object: id ? { id } : {} } } as StripeEventLike;
}
/** What core keeps of a v2 Account. */
export function accountStatusOf(a: V2Account): AccountStatus {
  const merchant = a.configuration?.merchant?.capabilities;
  const recipient = a.configuration?.recipient?.capabilities;
  const active = (c: { status?: string } | null | undefined) => c?.status === 'active';
  const entries = a.requirements?.entries ?? [];
  // Entries Stripe is waiting on the vendor for, that are due now or overdue.
  const due = entries.filter(
    (e) =>
      e.awaiting_action_from === 'user' &&
      (e.minimum_deadline.status === 'currently_due' || e.minimum_deadline.status === 'past_due'),
  );
  return {
    // A destination charge needs the account to take cards (merchant) and to receive the transfer (recipient):
    // Stripe refuses the Checkout Session while stripe_transfers is not active.
    chargesEnabled:
      active(merchant?.card_payments) && active(recipient?.stripe_balance?.stripe_transfers),
    // stripe_balance.payouts replaces the v1 `payouts` capability.
    payoutsEnabled:
      active(merchant?.stripe_balance?.payouts) || active(recipient?.stripe_balance?.payouts),
    // v2 has no details_submitted flag. The vendor has been through onboarding once they accepted Stripe's terms.
    detailsSubmitted: !entries.some((e) =>
      e.description.startsWith('identity.attestations.terms_of_service'),
    ),
    requirementsDue: [...new Set(due.map((e) => e.description))],
  };
}

/** The same fields from a v1 Account: the shape of the v1 `account.updated` event that v2 accounts also send. */
export function accountStatusOfV1(a: {
  charges_enabled?: boolean | null;
  payouts_enabled?: boolean | null;
  details_submitted?: boolean | null;
  requirements?: { currently_due?: string[] | null; past_due?: string[] | null } | null;
}): AccountStatus {
  return {
    chargesEnabled: !!a.charges_enabled,
    payoutsEnabled: !!a.payouts_enabled,
    detailsSubmitted: !!a.details_submitted,
    requirementsDue: [
      ...new Set([...(a.requirements?.currently_due ?? []), ...(a.requirements?.past_due ?? [])]),
    ],
  };
}
