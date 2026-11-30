// Shared setup for tests: in-process PostgreSQL, fake payment provider and a clock the test controls.
// `createTestApp({}, { stripe: true })` runs the real StripePaymentProvider against an in-memory stand-in for the
// Stripe SDK instead, so request shaping and webhook signatures are tested without a network.
import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import { createTestDb } from '@selly/db/testing';
import Stripe from 'stripe';
import { buildApp } from './app';
import { loadConfig } from './config';
import { type Context, type Database, silentLogger } from './context';
import type { EmailMessage } from './modules/events/email';
import { MemoryObjectStore } from './modules/media/storage';
import { FakePaymentProvider } from './modules/payments/fake';
import { FakeBilling } from './modules/payments/fake-billing';
import type { PaymentProvider } from './modules/payments/provider';
import { reconcileOnce } from './modules/payments/service';
import { type StripeClient, StripePaymentProvider } from './modules/payments/stripe';
import { PgliteSignals } from './signals';

export const SERVICE_TOKEN = 'test-service-token';
export const TEST_PASSWORD = 'correct horse battery';

const part = (...p: string[]) => p.join('');
/** What must not appear in any response any more (the previous payment and sign-in model). */
export const LEGACY_TERMS = new RegExp(
  [
    part('bit', 'coin'),
    part('light', 'ning'),
    part('nos', 'tr'),
    part('wal', 'let'),
    part('bol', 't11'),
    part('msa', 't'),
    part('total_', 's', 'at'),
    part('what', 'sapp'),
    part('pricing', '_currency'),
    part('pub', 'key'),
    'qr_svg',
    'invoice',
    '\\bsats?\\b',
    '\\brate\\b',
  ].join('|'),
  'i',
);
/** A path or field name of the previous model, assembled so the old words appear nowhere in the source. */
export const legacy = part;

type SessionParams = Stripe.Checkout.SessionCreateParams;
interface StoredSession {
  id: string;
  params: SessionParams;
  status: 'open' | 'complete' | 'expired';
  paymentStatus: 'unpaid' | 'paid';
  paymentIntent: string;
}

/** A v1-style test row as the v2 Account Stripe would return for it. */
function v2AccountOf(row: Record<string, unknown>): Stripe.V2.Core.Account {
  const requirements = (row.requirements ?? {}) as {
    currently_due?: string[];
    past_due?: string[];
  };
  const entry = (description: string, status: 'currently_due' | 'past_due' | 'eventually_due') => ({
    awaiting_action_from: 'user',
    description,
    minimum_deadline: { status },
  });
  const status = (on: unknown) => ({ status: on ? 'active' : 'restricted' });
  return {
    id: row.id,
    configuration: {
      merchant: {
        capabilities: {
          card_payments: status(row.charges_enabled),
          stripe_balance: { payouts: status(row.payouts_enabled) },
        },
      },
      recipient: {
        capabilities: { stripe_balance: { stripe_transfers: status(row.charges_enabled) } },
      },
    },
    requirements: {
      entries: [
        ...(requirements.currently_due ?? []).map((d) => entry(d, 'currently_due')),
        ...(requirements.past_due ?? []).map((d) => entry(d, 'past_due')),
        // Until onboarding is done, the terms of service are still to accept (v2 has no details_submitted).
        ...(row.details_submitted
          ? []
          : [entry('identity.attestations.terms_of_service.account.date', 'eventually_due')]),
      ],
    },
  } as unknown as Stripe.V2.Core.Account;
}

/**
 * The calls core makes to Stripe, answered from memory and recorded. `webhooks` is the SDK's own, so a signature
 * is really checked: sign a payload with `sign()`.
 */
export class FakeStripeClient implements StripeClient {
  readonly webhookSecret = 'whsec_test_secret';
  readonly calls: { method: string; params?: unknown; options?: unknown }[] = [];
  readonly sessions = new Map<string, StoredSession>();
  readonly accountRows = new Map<string, Record<string, unknown>>();
  /** Test switch: the next sessions.create fails like an unreachable Stripe. */
  failNextCreate = false;
  private n = 0;
  private readonly sdk = new Stripe('sk_test_unused');
  /** Stripe Billing: the subscriptions Checkout started and what happens to them. */
  readonly billing: FakeBilling;
  /** Test switch: Stripe refuses a portal session without a configuration, like a platform that has none saved. */
  portalNeedsConfiguration = false;
  readonly portalConfigurations: unknown[] = [];

  constructor(now: () => Date = () => new Date()) {
    this.billing = new FakeBilling(now, 'test');
  }

  callsTo(method: string) {
    return this.calls.filter((c) => c.method === method);
  }

  readonly checkout = {
    sessions: {
      create: async (params: SessionParams, options?: Stripe.RequestOptions) => {
        this.calls.push({ method: 'checkout.sessions.create', params, options });
        if (this.failNextCreate) {
          this.failNextCreate = false;
          throw new Error('stripe is unreachable');
        }
        const id = `cs_test_${++this.n}`;
        this.sessions.set(id, {
          id,
          params,
          status: 'open',
          paymentStatus: 'unpaid',
          paymentIntent: `pi_test_${this.n}`,
        });
        return {
          id,
          url: `https://checkout.stripe.test/c/pay/${id}`,
          expires_at: params.expires_at,
        } as unknown as Stripe.Checkout.Session;
      },
      retrieve: async (id: string) => {
        this.calls.push({ method: 'checkout.sessions.retrieve', params: id });
        const s = this.sessions.get(id);
        if (!s) throw Object.assign(new Error('No such session'), { code: 'resource_missing' });
        const item = s.params.line_items?.[0]?.price_data;
        return {
          id,
          status: s.status,
          payment_status: s.paymentStatus,
          payment_intent: s.paymentStatus === 'paid' ? s.paymentIntent : null,
          amount_total: item?.unit_amount ?? null,
          currency: item?.currency ?? null,
        } as unknown as Stripe.Checkout.Session;
      },
      expire: async (id: string) => {
        this.calls.push({ method: 'checkout.sessions.expire', params: id });
        const s = this.sessions.get(id);
        if (!s) throw Object.assign(new Error('No such session'), { code: 'resource_missing' });
        if (s.status !== 'open')
          throw Object.assign(new Error('Session is not open'), { statusCode: 400 });
        s.status = 'expired';
        return {};
      },
    },
  };

  readonly customers = {
    create: async (params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions) => {
      this.calls.push({ method: 'customers.create', params, options });
      return { id: `cus_test_${++this.n}` };
    },
  };

  readonly subscriptions = {
    retrieve: async (id: string) => {
      this.calls.push({ method: 'subscriptions.retrieve', params: id });
      return this.billing.object(id) as unknown as Stripe.Subscription;
    },
  };

  readonly billingPortal = {
    sessions: {
      create: async (params: Stripe.BillingPortal.SessionCreateParams) => {
        this.calls.push({ method: 'billingPortal.sessions.create', params });
        if (this.portalNeedsConfiguration && !params.configuration)
          throw new Error(
            'No configuration provided and your test mode default configuration has not been created.',
          );
        return { url: `https://billing.stripe.test/p/session/${params.customer}` };
      },
    },
    configurations: {
      create: async (params: Stripe.BillingPortal.ConfigurationCreateParams) => {
        this.calls.push({ method: 'billingPortal.configurations.create', params });
        this.portalConfigurations.push(params);
        return { id: `bpc_test_${++this.n}` };
      },
    },
  };

  /** Accounts v2: the stand-in keeps a v1-style row (see `setAccount`) and answers in the v2 shape. */
  readonly v2 = {
    core: {
      accounts: {
        create: async (
          params: Stripe.V2.Core.AccountCreateParams,
          options?: Stripe.RequestOptions,
        ) => {
          this.calls.push({ method: 'v2.accounts.create', params, options });
          const id = `acct_test_${++this.n}`;
          const row = {
            id,
            charges_enabled: false,
            payouts_enabled: false,
            details_submitted: false,
            requirements: { currently_due: ['external_account'], past_due: [] },
          };
          this.accountRows.set(id, row);
          return v2AccountOf(row);
        },
        retrieve: async (id: string, params?: Stripe.V2.Core.AccountRetrieveParams) => {
          this.calls.push({ method: 'v2.accounts.retrieve', params: { id, ...params } });
          const row = this.accountRows.get(id);
          if (!row) throw Object.assign(new Error('No such account'), { code: 'resource_missing' });
          return v2AccountOf(row);
        },
      },
      accountTokens: {
        create: async (params: Stripe.V2.Core.AccountTokenCreateParams) => {
          this.calls.push({ method: 'v2.accountTokens.create', params });
          return { id: `accttok_test_${++this.n}` };
        },
      },
      accountLinks: {
        create: async (params: Stripe.V2.Core.AccountLinkCreateParams) => {
          this.calls.push({ method: 'v2.accountLinks.create', params });
          const path = params.use_case.type === 'account_dashboard' ? 'dashboard' : 'setup';
          return { url: `https://connect.stripe.test/${path}/${params.account}` };
        },
      },
    },
  };
  readonly webhooks = {
    constructEvent: (payload: Buffer, header: string, secret: string) =>
      this.sdk.webhooks.constructEvent(payload, header, secret),
  };

  parseEventNotification(payload: Buffer, header: string, secret: string) {
    return this.sdk.parseEventNotification(payload, header, secret);
  }

  // ---------------------------------------------------------------- test helpers

  /** The customer pays this session on Stripe's page. */
  markPaid(id: string) {
    const s = this.sessions.get(id) as StoredSession;
    s.status = 'complete';
    s.paymentStatus = 'paid';
  }

  /** The vendor pays a subscription Checkout Session: the subscription starts. Returns the webhook events. */
  startSubscription(sessionId: string) {
    const s = this.sessions.get(sessionId) as StoredSession;
    const price = s.params.line_items?.[0]?.price_data;
    const m = s.params.metadata ?? {};
    s.status = 'complete';
    s.paymentStatus = 'paid';
    return this.billing.start({
      sessionId,
      customer: s.params.customer as string,
      vendorId: m.vendor_id as string,
      planId: m.plan_id as string,
      months: Number(m.months),
      amount: price?.unit_amount as number,
      currency: (price?.currency as string).toUpperCase(),
    });
  }

  /** What Stripe tells a platform when onboarding finishes (or breaks). */
  setAccount(id: string, patch: Record<string, unknown>) {
    this.accountRows.set(id, { ...(this.accountRows.get(id) ?? { id }), ...patch });
  }

  /** A connected account as `startOnboarding` would have created it. */
  async createAccount() {
    return this.v2.core.accounts.create({ dashboard: 'express' });
  }

  /** The signed body and header of a v2 (thin) event: it only points at the account. */
  signThin(type: string, accountId: string, secret = this.webhookSecret) {
    const payload = JSON.stringify({
      id: `evt_thin_${++this.n}`,
      object: 'v2.core.event',
      type,
      created: '2026-11-30T10:00:00.000Z',
      livemode: false,
      related_object: {
        id: accountId,
        type: 'v2.core.account',
        url: `/v2/core/accounts/${accountId}`,
      },
    });
    const signature = this.sdk.webhooks.generateTestHeaderString({ payload, secret });
    return { body: Buffer.from(payload), signature };
  }

  /** The signed body and header Stripe would send for this event. */
  sign(
    event: { id?: string; type: string; data: { object: Record<string, unknown> } },
    secret = this.webhookSecret,
  ) {
    const payload = JSON.stringify({ id: `evt_${++this.n}`, object: 'event', ...event });
    const signature = this.sdk.webhooks.generateTestHeaderString({ payload, secret });
    return { body: Buffer.from(payload), signature };
  }

  /** `checkout.session.completed` for a session as it stands now. */
  completedEvent(id: string, over: Record<string, unknown> = {}) {
    const s = this.sessions.get(id) as StoredSession;
    const item = s.params.line_items?.[0]?.price_data;
    return {
      type: 'checkout.session.completed',
      data: {
        object: {
          id,
          object: 'checkout.session',
          payment_status: s.paymentStatus,
          amount_total: item?.unit_amount,
          currency: item?.currency,
          payment_intent: s.paymentIntent,
          metadata: s.params.metadata,
          ...over,
        },
      },
    };
  }
}

/** env overrides the test configuration, for example a long SSE_POLL_MS to prove that a signal woke a stream. */
export async function createTestApp(
  env: Record<string, string> = {},
  opts: { stripe?: boolean } = {},
) {
  const { db: pg, client, close } = await createTestDb();
  // Real LISTEN/NOTIFY through PGlite: live streams wake on commit like in production.
  const signals = new PgliteSignals(client);
  await signals.start();
  const db = pg as unknown as Database;
  let time = new Date('2026-11-17T10:00:00Z');
  const clock = {
    now: () => new Date(time),
    advance: (ms: number) => {
      time = new Date(time.getTime() + ms);
    },
  };
  const config = loadConfig({
    NODE_ENV: 'test',
    SERVICE_TOKEN_AGENT: SERVICE_TOKEN,
    SSE_POLL_MS: '30',
    VENDOR_STREAM_SESSION_CHECK_MS: '50',
    ...(opts.stripe
      ? {
          PAYMENT_PROVIDER: 'stripe',
          STRIPE_SECRET_KEY: 'sk_test_unused',
          STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
        }
      : {}),
    ...env,
  } as NodeJS.ProcessEnv);
  const stripe = opts.stripe ? new FakeStripeClient(clock.now) : null;
  const fake = opts.stripe ? null : new FakePaymentProvider(config.APP_BASE_URL, clock.now);
  const payments: PaymentProvider = stripe
    ? new StripePaymentProvider(
        stripe,
        config.STRIPE_WEBHOOK_SECRET,
        clock.now,
        '',
        config.APP_BASE_URL,
      )
    : (fake as FakePaymentProvider);
  const media = new MemoryObjectStore();
  // Emails "sent" by core, for the tests to read (reset links, codes, alerts).
  const emails: EmailMessage[] = [];
  const ctx: Context = {
    config,
    db,
    now: clock.now,
    payments,
    media,
    signals,
    log: silentLogger,
    email: { send: async (m) => void emails.push(m) },
  };
  const app = buildApp(ctx);
  await app.ready();
  return {
    app,
    ctx,
    emails,
    db,
    /** The fake provider (null with `{ stripe: true }`). */
    fake,
    /** The Stripe stand-in (null unless `{ stripe: true }`). */
    stripe,
    media,
    clock,
    close: async () => {
      await app.close();
      signals.close();
      await close();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;

/** The Origin header every browser request to core carries. */
export const originOf = (t: TestApp) => new URL(t.ctx.config.APP_BASE_URL).origin;

/** The session cookie out of a response, as a `cookie` request header value, or null. */
export const cookieFrom = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((x) => x.name === 'selly_session');
  return c ? `selly_session=${c.value}` : null;
};

let emailCounter = 0;
export const uniqueEmail = (prefix = 'user') => `${prefix}${++emailCounter}@example.test`;

/** Signs up through the HTTP API. Returns the cookie to send with later requests. */
export async function signUp(
  t: TestApp,
  opts: { email?: string; password?: string; deviceLabel?: string } = {},
) {
  const email = opts.email ?? uniqueEmail();
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    headers: { origin: originOf(t) },
    payload: {
      email,
      password: opts.password ?? TEST_PASSWORD,
      ...(opts.deviceLabel ? { device_label: opts.deviceLabel } : {}),
    },
  });
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.statusCode} ${res.body}`);
  return {
    res,
    email,
    cookie: cookieFrom(res) as string,
    accountId: res.json().account.id as string,
  };
}

/** Signs up and creates the shop (which starts the trial). Returns the vendor id and the cookie. */
export async function signUpVendor(
  t: TestApp,
  opts: {
    slug?: string;
    email?: string;
    password?: string;
    currency?: string;
    displayName?: string;
  } = {},
) {
  const account = await signUp(t, opts);
  const slug = opts.slug ?? `shop-${++emailCounter}`;
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/vendors',
    headers: { origin: originOf(t), cookie: account.cookie },
    payload: {
      display_name: opts.displayName ?? `Shop ${slug}`,
      slug,
      ...(opts.currency ? { currency: opts.currency } : {}),
    },
  });
  if (res.statusCode !== 201) throw new Error(`create shop failed: ${res.statusCode} ${res.body}`);
  return { ...account, slug, vendorId: res.json().id as string };
}

/** A shop with one product in two sizes and a delivery zone. Returns ids for the tests. */
export async function createShop(
  db: Database,
  slug: string,
  opts: {
    stock?: number;
    negotiate?: boolean;
    plan?: 'starter' | 'pro' | 'business' | null;
    /** A Stripe account that can take charges (the fake provider needs none). Default true. */
    payouts?: boolean;
    currency?: string;
  } = {},
) {
  const currency = opts.currency ?? 'USD';
  const [v] = await db
    .insert(core.vendors)
    .values({
      displayName: `Shop ${slug}`,
      slug,
      currency,
      settings: {
        delivery: {
          zones: [{ id: 'local', label: 'Local delivery', fee: { amount: 500, currency } }],
          pickup: { available: true, address_text: '12 Market Street' },
        },
        agent: { negotiation: { mode: opts.negotiate ? 'allow' : 'fixed', max_discount_pct: 10 } },
      },
    })
    .returning();
  const vendorId = (v as { id: string }).id;
  if (opts.plan !== null) {
    // Far from the test clock (2026-11-17), so the shop stays open in every test.
    await db.insert(core.subscriptions).values({
      vendorId,
      planId: opts.plan ?? 'pro',
      status: 'active',
      currentPeriodStart: new Date('2026-01-01T00:00:00Z'),
      currentPeriodEnd: new Date('2030-01-01T00:00:00Z'),
    });
  }
  if (opts.payouts !== false) {
    await db.insert(core.stripeAccounts).values({
      vendorId,
      stripeAccountId: `acct_shop_${slug}`,
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
  }
  const [p] = await db
    .insert(core.products)
    .values({
      vendorId,
      title: 'Black wrap dress',
      slug: 'black-wrap-dress',
      description: 'Cotton wrap dress, midi length',
      priceAmount: 7900,
      priceCurrency: currency,
    })
    .returning();
  const productId = (p as { id: string }).id;
  const [variant] = await db
    .insert(core.productVariants)
    .values({ productId, options: { size: '42', color: 'black' }, onHand: opts.stock ?? 3 })
    .returning();
  return { vendorId, productId, variantId: (variant as { id: string }).id };
}

/** One dress (7900) plus local delivery (500): 8400. */
export const orderPayload = (
  slug: string,
  variantId: string,
  over: Record<string, unknown> = {},
) => ({
  store_slug: slug,
  channel: 'web',
  customer: { display_name: 'Maya', phone_e164: '+14155550123' },
  items: [{ variant_id: variantId, quantity: 1 }],
  delivery: {
    method: 'delivery',
    zone_id: 'local',
    address_text: '5 Oak Street',
    note: 'Call before',
  },
  expected_total: { amount: 8400, currency: 'USD' },
  ...over,
});

let n = 0;
export const idemKey = () => `test-key-${String(++n).padStart(8, '0')}-abcdef`;

/** Places an order through the public API and returns its token and number. */
export async function placeOrder(
  t: TestApp,
  slug: string,
  variantId: string,
  over: Record<string, unknown> = {},
) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/v1/orders',
    headers: { 'idempotency-key': idemKey() },
    payload: orderPayload(slug, variantId, over),
  });
  if (res.statusCode !== 201) throw new Error(`order failed: ${res.statusCode} ${res.body}`);
  const body = res.json();
  return {
    res,
    body,
    token: body.order.public_token as string,
    number: body.order.number as string,
  };
}

/** Opens the order's Checkout Session (what the "Pay" button does). Returns the response body. */
export async function startCheckout(t: TestApp, token: string) {
  const res = await t.app.inject({ method: 'POST', url: `/api/v1/checkout/${token}/session` });
  if (res.statusCode !== 200 && res.statusCode !== 201)
    throw new Error(`session failed: ${res.statusCode} ${res.body}`);
  const session = res.json();
  const [pay] = await t.db
    .select()
    .from(core.payments)
    .where(eq(core.payments.id, session.payment_id as string));
  return {
    res,
    session,
    providerSessionId: (pay as { providerSessionId: string }).providerSessionId,
  };
}

/**
 * The customer pays an order: opens its Checkout Session if needed, pays it on the provider's side, and lets the
 * reconciler notice (what a webhook would do sooner).
 */
export async function payOrder(t: TestApp, token: string) {
  const { providerSessionId, session } = await startCheckout(t, token);
  if (t.fake) t.fake.markPaid(providerSessionId);
  else t.stripe?.markPaid(providerSessionId);
  await reconcileOnce(t.ctx);
  return { providerSessionId, session };
}
