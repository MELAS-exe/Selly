# Handover notes

Notes for the next developer. The code base was rebuilt from its first stack (crypto payments, key-based sign-in, French first) to Stripe, email and
password, multi-currency and English first. The spec is [`.kiro/specs/stripe-email-auth`](.kiro/specs/stripe-email-auth);
the API contract is [`docs/api.json`](docs/api.json).

## What runs where

| Piece         | Port | Role                                                                                           |
| ------------- | ---- | ---------------------------------------------------------------------------------------------- |
| `apps/web`    | 3000 | Next.js: landing, storefronts (`/s/<slug>`), checkout (`/c/<token>`), dashboard (`/app/*`)     |
| `apps/core`   | 4000 | Fastify: auth, catalog, orders, payments (Stripe), Connect payouts, subscriptions, media       |
| `apps/agent`  | 4100 | Fastify: Selly, the sales and vendor assistant; calls core's internal API with a service token |
| PostgreSQL 18 | 5432 | Schemas `core` and `agent`; core applies the migrations at start                               |
| RustFS (S3)   | 9000 | Photos; buckets are made by `storage-init`                                                     |

Core runs background jobs: the **reconciler** (`RECONCILE_INTERVAL_MS`, polls open Checkout Sessions and expires unpaid
orders and re-reads plan subscriptions whose period just ended), a late-payment lookup (`LATE_PAYMENT_INTERVAL_MS`), the
subscription job (`SUBSCRIPTION_JOB_INTERVAL_MS`: grace, suspension, reminders for plans that will not renew), the events dispatcher to the agent (`EVENTS_DISPATCH_INTERVAL_MS`) and the
alerts worker (`ALERTS_INTERVAL_MS`).

## Run it

```sh
pnpm install
cp .env.example .env
docker compose up -d postgres storage storage-init
pnpm dev
```

Set `MEDIA_STORE=s3` in `.env` for photo uploads from the browser.

### With `PAYMENT_PROVIDER=fake` (default)

Stripe is simulated in memory: no account, no network, every vendor counts as onboarded. A checkout URL is
`/dev/fake-checkout/<session>`; core serves `GET` and `POST /api/v1/dev/fake-checkout/<session>[/pay]` for it (only when
the provider is `fake`, and never in production unless `ALLOW_DEV_SECRETS=true`). Fake sessions live in memory, so a core
restart forgets them. `pnpm --filter @selly/core exec tsx scripts/demo-shop.mts` makes a demo shop with paid orders.

### With Stripe test keys

1. `.env`: `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_PUBLISHABLE_KEY=pk_test_...`.
2. `stripe listen --forward-to localhost:4000/api/v1/webhooks/stripe`, then put the printed `whsec_...` in
   `STRIPE_WEBHOOK_SECRET`. Core refuses to start with `PAYMENT_PROVIDER=stripe` if the secret key or the webhook secret
   is missing.
3. Restart core. Test card: `4242 4242 4242 4242`, any future expiry, any CVC.

## Payments model

- **Orders:** the customer pays on Stripe Checkout. Core creates the session with the vendor's connected account as the
  destination and an application fee of `PLATFORM_FEE_BPS`. The order turns paid on `checkout.session.completed`
  (webhook) or when the reconciler sees the session paid. Settlement is keyed by provider and session id, so it is
  idempotent, and late or double payments raise an attention flag.
- **Selly's own plans:** Stripe Billing subscriptions. `POST /api/v1/vendors/me/subscription/checkout` creates a
  Checkout Session in `subscription` mode on the platform account (price from the `plans` table, in the plan currency)
  on the vendor's Stripe Customer. Stripe renews, retries and invoices; `invoice.paid` extends the period and
  `invoice.payment_failed` starts the 7-day grace. `POST /api/v1/vendors/me/subscription/portal` (needs a password check)
  opens the Stripe Customer Portal for card, cancellation and invoices. A new shop starts with a free trial.
- **Connect Express onboarding:** in the dashboard, **Payouts** (`/app/payouts`) calls
  `POST /api/v1/vendors/me/payouts/onboarding` (needs a recent password check). Core creates the Express account
  (country from the vendor, else `STRIPE_CONNECT_COUNTRY_DEFAULT`) and returns a Stripe AccountLink. `account.updated`
  webhooks and `GET /api/v1/vendors/me/payouts` refresh the status (`not_started`, `pending`, `active`, `restricted`).
  `POST /api/v1/vendors/me/payouts/dashboard-link` opens the Express dashboard.
- **Webhooks:** `POST /api/v1/webhooks/stripe` takes the raw body, checks `Stripe-Signature`, and is idempotent through
  the `stripe_events` table. Handled: `checkout.session.completed` (and `async_payment_succeeded`),
  `checkout.session.expired`, `account.updated`, `invoice.paid`, `invoice.payment_failed`,
  `customer.subscription.updated`, `customer.subscription.deleted`.

## Known gaps

Out of scope per section 8 of the design, and not built:

- Refunds.
- Tax calculation (Stripe Tax).
- Multi-currency carts. A shop has one currency, and a cart has one currency.
- Email verification of new accounts.
- Social login.

Also:

- No WhatsApp or Instagram channel yet; the chat on the storefront proves the agent end to end.
- `STRIPE_PUBLISHABLE_KEY` is in `.env.example` but no code reads it (checkout is a redirect to Stripe).
- The `/dev/fake-checkout/<session>` page that core's fake provider points to is not in `apps/web` yet. Until it is, a fake
  checkout is paid through the core dev routes above.
- `docker-compose.yml`, `render.yaml`, `infra/` and the `infra:up` script still carry settings from the old stack
  (a relay service, a key-encryption volume, a demo service for the old payments). Only the `postgres`, `storage` and `storage-init`
  services are needed.
- Old screenshots were removed from the README; new ones need to be taken.

## Before you ship

- Rotate any Stripe key that was ever pasted in a chat, ticket or log, and set live keys only in your host's secret
  store.
- Production needs `SERVICE_TOKEN_AGENT` and `EVENTS_HMAC_SECRET` set to random values of 32+ characters, a real
  `EMAIL_PROVIDER` (`resend`), and `PAYMENT_PROVIDER=stripe`.
- Register `https://<your-core-host>/api/v1/webhooks/stripe` as a webhook endpoint in Stripe for the events above,
  and use its signing secret.

## Delete this file

Once the gaps you care about are closed and merged, delete this file.
