# Design: Stripe, email/password, international

This file is the contract between workstreams. If you must deviate, change this file too.

## 1. Data model (`packages/db/src/core/schema.ts`)

Removed: `vendor_keys`, `nostr_challenges`, `wallet_connections`, `wallet_pairings`, `rate_quotes`, `invoices`,
`subscription_invoices`, enum `currency` (XOF|SAT).

| Table                                                      | Columns (new or changed)                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vendor_accounts`                                          | `id`, `email` citext unique, `password_hash` text, `vendor_id` uuid null -> vendors (unique), `created_at`, `last_login_at`                                                                                                                                                                                                                                            |
| `password_resets`                                          | `id`, `account_id`, `token_hash` bytea unique, `expires_at`, `used_at`, `created_at`                                                                                                                                                                                                                                                                                   |
| `vendor_sessions`                                          | `pubkey` replaced by `account_id` (not null, -> vendor_accounts); `vendor_id`, `token_hash`, `device_label`, `step_up_at`, ... unchanged                                                                                                                                                                                                                               |
| `vendors`                                                  | add `currency` char(3) default `'USD'` (ISO 4217, upper), `locale` default `'en-US'`; `contact_whatsapp_e164` renamed `contact_phone_e164` (keep E.164 check)                                                                                                                                                                                                          |
| `stripe_accounts`                                          | `id`, `vendor_id` unique -> vendors, `stripe_account_id` text unique, `charges_enabled` bool, `payouts_enabled` bool, `details_submitted` bool, `requirements_due` text[] , `updated_at`, `created_at`                                                                                                                                                                 |
| `products`                                                 | `price_amount` (minor units), `price_currency` becomes `char(3)`                                                                                                                                                                                                                                                                                                       |
| `product_variants`                                         | `price_override` minor units                                                                                                                                                                                                                                                                                                                                           |
| `orders`                                                   | `pricing_currency` -> `currency` char(3); `subtotal_xof`,`delivery_fee_xof`,`discount_xof`,`total_xof` -> `subtotal_amount`,`delivery_fee_amount`,`discount_amount`,`total_amount`; drop `total_msat`, `rate_quote_id`; add `customer_email` text null                                                                                                                 |
| `order_items`                                              | `price_currency` char(3)                                                                                                                                                                                                                                                                                                                                               |
| `payments` (replaces `invoices`)                           | `id`, `order_id`, `vendor_id`, `provider` ('stripe'\|'fake'), `provider_session_id` text, `provider_payment_intent_id` text null, `checkout_url` text, `amount` (minor), `currency` char(3), `application_fee_amount` default 0, `status` ('pending'\|'paid'\|'expired'\|'cancelled'), `expires_at`, `paid_at`, `created_at`; unique(`provider`,`provider_session_id`) |
| `plans`                                                    | `monthly_price_sat` -> `monthly_price` (minor units, platform currency), `currency` char(3)                                                                                                                                                                                                                                                                            |
| `subscription_payments` (replaces `subscription_invoices`) | same shape as before with `list_price`, `credit`, `amount` (minor), `currency`, `provider`, `provider_session_id`, `provider_payment_intent_id`, `checkout_url`, `status` ('pending'\|'paid'\|'expired'\|'cancelled'), `paid_at`, `period_start`, `period_end`, `months` in (1,3,12)                                                                                   |
| `stripe_events`                                            | `id` text pk (Stripe event id), `type`, `received_at` - webhook idempotency                                                                                                                                                                                                                                                                                            |

Currency columns are plain `char(3)` with a check `~ '^[A-Z]{3}$'`. Migrations are regenerated from scratch (single
fresh history: extensions, generated schema, plan seed). There is no data migration; deploy on a new database.

Plan seed (USD minor units): starter 900, pro 2900, business 7900 per month; period prices 3 months = 95% of
3x monthly, 12 months = 10 x monthly. Limits unchanged except `nostr_dm_alerts` -> `email_alerts` (starter false,
pro/business true).

## 2. `@selly/money`

Pure functions, no BTC. Exports: `currencyExponent(code)`, `isSupportedCurrency(code)`, `toMinor(decimalString, code)`,
`formatMoney(amount, code, locale?)`, `applyBps(amount, bps)` (round half up, for platform fee),
`sumMoney`. Zero-decimal (JPY, KRW...) and three-decimal (KWD...) currencies handled through `Intl`. Stripe-supported
set only, 3-decimal currencies excluded (Stripe rounds them oddly). `@selly/contracts` keeps `Money = {amount, currency}`.

## 3. Payment provider (`apps/core/src/modules/payments`)

```ts
interface CheckoutRequest {
  kind: 'order' | 'subscription';
  reference: string; // our payments.id / subscription_payments.id (client_reference_id + metadata)
  amount: number;
  currency: string;
  description: string;
  connectedAccountId?: string; // destination charge target (orders only)
  applicationFeeAmount?: number;
  customerEmail?: string;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date; // Stripe allows 30 min .. 24 h; clamp
}
interface CheckoutCreated {
  sessionId: string;
  url: string;
  expiresAt: Date;
}
interface CheckoutLookup {
  status: 'open' | 'paid' | 'expired';
  paymentIntentId?: string;
}
interface PaymentProvider {
  createCheckout(r: CheckoutRequest): Promise<CheckoutCreated>;
  lookupCheckout(sessionId: string): Promise<CheckoutLookup>;
  expireCheckout(sessionId: string): Promise<void>;
  // Connect
  createConnectedAccount(v: {
    vendorId: string;
    email: string;
    country?: string;
  }): Promise<{ accountId: string }>;
  accountOnboardingLink(
    accountId: string,
    returnUrl: string,
    refreshUrl: string,
  ): Promise<{ url: string }>;
  accountStatus(accountId: string): Promise<{
    chargesEnabled: boolean;
    payoutsEnabled: boolean;
    detailsSubmitted: boolean;
    requirementsDue: string[];
  }>;
  accountDashboardLink(accountId: string): Promise<{ url: string }>;
  // Webhooks
  parseWebhook(rawBody: Buffer, signature: string | undefined): StripeEventLike; // throws on bad signature
}
```

`StripePaymentProvider` uses the official `stripe` npm package (pin a current major; do not hand-roll HTTP).
`FakePaymentProvider` keeps state in memory, returns `${APP_BASE_URL}/dev/fake-checkout/<session>` style URLs, exposes
`markPaid(sessionId)` for tests and the demo, and treats every vendor as fully onboarded. Selected by
`PAYMENT_PROVIDER=fake|stripe` (default `fake`). `stripe` requires `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`,
checked at startup. Context field: `ctx.payments: PaymentProvider` (replaces `ctx.invoices`, `ctx.rates`, `ctx.keyring`).

Settlement is keyed by `(provider, provider_session_id)`; it stays idempotent and keeps the late-payment and
paid-twice attention logic. The reconciler keeps polling `lookupCheckout` for pending payments (webhooks only make it
faster). Late-payment window (24 h) stays.

## 4. HTTP API changes

### Auth (replaces `/api/v1/auth/nostr/*` and `/api/v1/vendors/me/keys*`)

| Method     | Path                               | Body                               | Result                                                                         |
| ---------- | ---------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------ |
| POST       | `/api/v1/auth/signup`              | `{email, password, device_label?}` | 201 `{session, account:{id,email}, vendor:null}` + cookie                      |
| POST       | `/api/v1/auth/login`               | `{email, password, device_label?}` | 200 same shape, `vendor` is the summary or null + cookie                       |
| POST       | `/api/v1/auth/logout`              |                                    | 204                                                                            |
| GET        | `/api/v1/auth/me`                  |                                    | `{session, account, vendor}` or 401                                            |
| POST       | `/api/v1/auth/step-up`             | `{password}`                       | `{session}` (`step_up_expires_at` set)                                         |
| POST       | `/api/v1/auth/password/forgot`     | `{email}`                          | always 202; emails a link `${APP_BASE_URL}/reset-password?token=...` valid 1 h |
| POST       | `/api/v1/auth/password/reset`      | `{token, password}`                | 204; revokes all sessions of the account                                       |
| POST       | `/api/v1/auth/password/change`     | `{current_password, new_password}` | 204; revokes the other sessions                                                |
| GET/DELETE | `/api/v1/auth/sessions[/:id]`      |                                    | unchanged                                                                      |
| POST       | `/internal/v1/sessions/introspect` | `{session_cookie}`                 | `{valid, vendor_id, account_id, email, step_up_expires_at}`                    |

Error codes: `CHALLENGE_INVALID` -> `INVALID_CREDENTIALS` (401), add `EMAIL_TAKEN` (409), `RESET_TOKEN_INVALID` (410).
Remove `NWC_*`, `RATE_UNAVAILABLE`, `INVOICE_EXPIRED` -> `CHECKOUT_EXPIRED` (410). Keep `STEP_UP_REQUIRED`.
`POST /api/v1/vendors` body gains `currency` (ISO 4217, default USD), `contact_phone_e164`; no `whatsapp` naming.

### Payments and payouts

| Method | Path                                             | Notes                                                                                                                                                                                                |
| ------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/v1/checkout/:token/session`                | replaces `/invoice`; creates (or returns the live) Stripe Checkout Session; `{checkout_url, expires_at, payment_id}`                                                                                 |
| GET    | `/api/v1/checkout/:token`                        | order view: `total:{amount,currency}`, no sats, no rate; adds `payment:{status, checkout_url}`                                                                                                       |
| GET    | `/api/v1/checkout/:token/status`, `/events`      | unchanged shape minus sats                                                                                                                                                                           |
| POST   | `/api/v1/webhooks/stripe`                        | raw body, `Stripe-Signature`; handles `checkout.session.completed`, `checkout.session.expired`, `account.updated`; idempotent through `stripe_events`; 200 on duplicates; no cookie, no origin check |
| GET    | `/api/v1/vendors/me/payouts`                     | `{status:'not_started'\|'pending'\|'active'\|'restricted', charges_enabled, payouts_enabled, requirements_due[]}` (refreshes from Stripe)                                                            |
| POST   | `/api/v1/vendors/me/payouts/onboarding`          | needs step-up; creates the Express account if needed; `{url}` (Stripe AccountLink)                                                                                                                   |
| POST   | `/api/v1/vendors/me/payouts/dashboard-link`      | `{url}` (Stripe Express dashboard)                                                                                                                                                                   |
| GET    | `/api/v1/vendors/me/subscription`                | unchanged shape, money in `{amount,currency}` minor units                                                                                                                                            |
| POST   | `/api/v1/vendors/me/subscription/checkout`       | `{plan_id, months}` replaces `/invoices` POST; returns `{payment_id, checkout_url, amount, currency, ...}`                                                                                           |
| GET    | `/api/v1/vendors/me/subscription/payments[/:id]` | replaces `/invoices`                                                                                                                                                                                 |
| GET    | `/api/v1/plans`                                  | prices `{amount, currency}`; no `rate`.                                                                                                                                                              |

Removed: `/api/v1/rates/btc-xof`, `/api/v1/vendors/me/wallet*`, `/api/v1/checkout/:token/invoice`.
Orders: `total_sat`, `total_msat`, `rate` removed everywhere (API, events `order.*`, agent tool outputs).
Dashboard metrics: revenue in vendor currency minor units, no sats.
Events `wallet.*` removed; add `payouts.updated`.

## 5. Config (`apps/core/src/config.ts`) and env

Removed: `INVOICE_PROVIDER`, `LIGHTNING_NETWORK`, `NWC_*`, `LNURL_ALLOW_INSECURE`, `PLATFORM_LUD16`, `RATE_SOURCES`,
`SECRETS_PLATFORM_NWC_URI`, `SECRETS_PLATFORM_NOSTR_KEY`, `NOSTR_DM_RELAYS`, `NWC_PAIRING_RELAYS`, `NWC_ALLOW_INSECURE_RELAYS`,
`LATE_PAYMENT_INTERVAL_MS` stays. Keyring (`SECRETS_KEK_V*`) removed with `secrets.ts`.
Added: `PAYMENT_PROVIDER`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PLATFORM_FEE_BPS` (default 0, 0..3000),
`PLATFORM_CURRENCY` (default USD), `STRIPE_CONNECT_COUNTRY_DEFAULT` (default `US`).
`EMAIL_FROM` default `Selly <no-reply@selly.app>`. All other variables (DB, S3, LLM, ASR, VAPID, service tokens, HMAC...)
are untouched. Existing `.env*` files in the repo keep their values; only Bitcoin keys are dropped and Stripe keys added.

## 6. Web (`apps/web`)

- `t(fr, en)` stays; `langOf` returns `'en'` unless the locale starts with `fr`.
- Route renames: `/tarifs`->`/pricing`, `/app/commandes`->`/app/orders`, `/app/catalogue`->`/app/catalog`,
  `/app/brouillons`->`/app/drafts`, `/app/discussions`->`/app/conversations`, `/app/portefeuille`->`/app/payouts`,
  `/app/reglages`->`/app/settings`, `/app/securite`->`/app/security`, `/app/abonnement`->`/app/billing`,
  `/app/assistant` same. `/aide/payer-en-bitcoin` deleted. Add `/app/signup`, `/reset-password`, `/forgot-password`.
- `/app/login` is an email + password form with a link to sign up and one to reset.
- `lib/nostr-signers.ts`, `lib/sign-in.ts`, `components/auth/sign-in.tsx` replaced by a plain auth form.
- Checkout page `/c/[token]`: summary, then "Pay securely with Stripe" which POSTs `/session` and redirects; polls status
  on return (`?paid=1`).
- Onboarding wizard: shop name, currency, contact phone (optional), Stripe payouts step (skippable), first product.
- Money everywhere via `formatMoney`. No sats toggle, no rate display.

## 7. Agent (`apps/agent`)

Tool outputs and fake core drop sats/rates. `core/types.ts` mirrors the new money shape. Prompts: no Bitcoin, no
country-specific wording, reply in the customer's language. Eval cases and tests updated.

## 8. Out of scope

Refund flows, tax calculation (Stripe Tax), multi-currency carts, email verification of new accounts, social login.
