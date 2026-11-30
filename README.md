<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/selly-wordmark-light.png">
    <img src="apps/web/public/brand/selly-wordmark.png" alt="Selly" width="260">
  </picture>
</p>

<p align="center">
  <strong>An online shop, an AI sales assistant and card payments, in one link.</strong><br>
  Chat-first storefronts for small vendors, anywhere in the world.
</p>

<p align="center">
  <img src="apps/web/public/brand/selly-mascot.png" alt="Selly, the sales assistant mascot" width="180">
</p>

## Screenshots

Taken from the running app (fake payment provider, demo shop Maple & Co).

|                                                           |                                                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------- |
| ![Landing](docs/screenshots/landing.png)                  | ![Pricing](docs/screenshots/pricing.png)                         |
| ![Storefront](docs/screenshots/storefront.png)            | ![Product](docs/screenshots/product.png)                         |
| ![Checkout](docs/screenshots/checkout.png)                | ![Payment received](docs/screenshots/payment-success.png)        |
| ![Dashboard](docs/screenshots/dashboard.png)              | ![Orders](docs/screenshots/orders.png)                           |
| ![Payouts (Stripe Connect)](docs/screenshots/payouts.png) | ![Billing (Stripe Billing)](docs/screenshots/billing.png)        |
| ![Sign in](docs/screenshots/login.png)                    | ![Storefront on a phone](docs/screenshots/storefront-mobile.png) |

## What Selly does

A vendor sets up a shop in a few minutes and gets a link. Customers browse it from their phone, ask Selly (the shop's
AI assistant) about products, sizes and delivery, and pay by card through Stripe Checkout. The money goes to the
vendor's own Stripe account. The vendor runs everything from a dashboard: orders, conversations, catalog, payouts and
subscription.

- **A storefront per vendor.** Logo, colors, banner and welcome text; a catalog with photos, variants and stock; a cart
  with delivery zones or pickup; a checkout page that follows the order until delivery.
- **Selly, the sales assistant.** A chat in every shop that answers questions, shows products and builds carts. The
  vendor can take over a conversation at any time.
- **Stripe payments.** Customers pay on Stripe Checkout. Each vendor is paid through a Stripe Connect Express account
  (destination charges, with an optional platform fee). Selly's own plans are Stripe Billing subscriptions on the
  platform's Stripe account: Stripe renews them, sends the invoices and hosts the Customer Portal.
- **Email and password sign-in.** Vendors sign up with an email and a password. Sessions are httpOnly cookies, and
  sensitive actions ask for the password again (step-up).
- **Multi-currency.** Money is stored as integer minor units plus an ISO 4217 currency (see `@selly/money`). Each shop
  has one currency.
- **English by default, French available.** The UI and the assistant reply in the customer's language.

The spec this version was built from is in [`.kiro/specs/stripe-email-auth`](.kiro/specs/stripe-email-auth)
([design](.kiro/specs/stripe-email-auth/design.md), [requirements](.kiro/specs/stripe-email-auth/requirements.md)).

## Quick start

Requirements: **Node >= 24** (see `.nvmrc`), **pnpm 10**, and Docker (PostgreSQL and S3-compatible storage).

```bash
pnpm install
cp .env.example .env
docker compose up -d postgres storage storage-init
pnpm dev          # web on :3000, core on :4000, agent on :4100
```

With the defaults (`PAYMENT_PROVIDER=fake`, `LLM_PRIMARY=demo`) no Stripe account and no AI key are needed. Core applies
the migrations and loads a small demo shop (`maple-and-co`) at start (`MIGRATE_ON_START` and `SEED_DEMO`).

- Demo shop: http://localhost:3000/s/maple-and-co
- Sign up as a vendor: http://localhost:3000/app/signup
- Pricing: http://localhost:3000/pricing

For a fuller demo shop (account, products, paid orders), run with core up:

```bash
DEMO_EMAIL=you@example.com DEMO_PASSWORD='choose-a-password' \
  pnpm --filter @selly/core exec tsx scripts/demo-shop.mts
```

It creates the shop `maple-and-co` in USD. It needs `PAYMENT_PROVIDER=fake`.

## Environment variables

Copy [`.env.example`](.env.example) to `.env`. The full list with comments is there; the main variables are below.
Defaults are those of `apps/core/src/config.ts` unless noted.

| Variable                                                                | Default                                                  | Purpose                                                                                            |
| ----------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `PAYMENT_PROVIDER`                                                      | `fake`                                                   | `fake` simulates Stripe in memory (no network). `stripe` uses real Stripe.                         |
| `STRIPE_SECRET_KEY`                                                     | empty                                                    | `sk_test_...` or `sk_live_...`. Required when `PAYMENT_PROVIDER=stripe`.                           |
| `STRIPE_WEBHOOK_SECRET`                                                 | empty                                                    | `whsec_...`. Required when `PAYMENT_PROVIDER=stripe`.                                              |
| `STRIPE_PUBLISHABLE_KEY`                                                | empty                                                    | `pk_test_...`. Listed in `.env.example`; no code reads it yet (checkout is a redirect).            |
| `PLATFORM_FEE_BPS`                                                      | `0`                                                      | Platform fee on each order in basis points (250 = 2.5%), 0 to 3000.                                |
| `PLATFORM_CURRENCY`                                                     | `USD`                                                    | ISO 4217 currency of Selly's own subscription plans.                                               |
| `STRIPE_CONNECT_COUNTRY_DEFAULT`                                        | `US`                                                     | Country (ISO 3166-1 alpha-2) of a new Express account when the vendor does not pick one.           |
| `APP_BASE_URL`                                                          | `http://localhost:3000`                                  | Public URL of the web app (Stripe return URLs, email links, origin check).                         |
| `CORE_URL`, `AGENT_URL`                                                 | `http://localhost:4000`, `:4100`                         | Where the web app proxies `/api/v1`.                                                               |
| `WEB_PORT`, `CORE_PORT`, `AGENT_PORT`                                   | `3000`, `4000`, `4100`                                   | Ports of the three apps.                                                                           |
| `DATABASE_URL`                                                          | `postgres://selly:selly@localhost:5432/selly`            | PostgreSQL (schemas `core` and `agent`).                                                           |
| `MEDIA_STORE`                                                           | `memory`                                                 | `memory` or `s3`. Use `s3` for photo uploads from the browser.                                     |
| `S3_ENDPOINT`, `S3_BUCKET_PUBLIC`, `S3_BUCKET_PRIVATE`                  | `http://localhost:9000`, `selly-public`, `selly-private` | S3-compatible storage (RustFS in Docker, Cloudflare R2 in production).                             |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`                              | empty (`.env.example` has the local values)              | Storage credentials.                                                                               |
| `SERVICE_TOKEN_AGENT`                                                   | dev value                                                | Token the agent uses to call core. Production needs 32+ random characters.                         |
| `EVENTS_HMAC_SECRET`                                                    | dev value                                                | Signs the events core sends to the agent. Production needs 32+ random characters.                  |
| `LLM_PRIMARY`                                                           | `demo` (`.env.example`)                                  | `demo` (rule-based, no key), `scripted`, a Claude model id, or `groq:`/`ollama:`/`openai:` models. |
| `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`                   | empty                                                    | Keys for the chosen LLM provider.                                                                  |
| `EMAIL_PROVIDER`                                                        | `none` (`.env.example`: `log`)                           | `none`, `log` (prints password-reset links in core's log) or `resend`.                             |
| `RECONCILE_INTERVAL_MS`                                                 | `5000`                                                   | How often core checks open Checkout Sessions and expires unpaid orders.                            |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | empty                                                    | Web Push alerts for vendors.                                                                       |

In production, core refuses to start with the development secrets, and refuses `PAYMENT_PROVIDER=fake`.

## Payments

### Without Stripe (`PAYMENT_PROVIDER=fake`)

Core simulates Stripe in memory. Every vendor counts as fully onboarded. A checkout URL points to
`/dev/fake-checkout/<session>`, and core serves the matching dev routes `GET` and `POST
/api/v1/dev/fake-checkout/<session>[/pay]` (development only).

### With Stripe test keys

1. Create a Stripe account, and enable Connect in the dashboard (Express accounts).
2. In `.env`: `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_PUBLISHABLE_KEY=pk_test_...`.
3. Forward webhooks to core and copy the `whsec_...` secret that the command prints into `STRIPE_WEBHOOK_SECRET`:

   ```bash
   stripe listen --forward-to localhost:4000/api/v1/webhooks/stripe
   ```

4. Restart core. In the dashboard, open **Payouts** and complete the Connect Express onboarding in test mode.
5. Order from the shop and pay with the test card `4242 4242 4242 4242`, any future expiry, any CVC.

Core handles `checkout.session.completed`, `checkout.session.expired`, `account.updated` and, for Selly's own plans,
`invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`. Webhooks
are idempotent (`stripe_events`), and a reconciler polls open sessions and re-reads plan subscriptions as a backup.
To test a plan purchase, subscribe from **Billing** with the same test card; **Manage billing** opens the Customer
Portal (in test mode Stripe asks you to save the portal settings once at
https://dashboard.stripe.com/test/settings/billing/portal, otherwise core creates a configuration through the API).

## Architecture

```mermaid
flowchart LR
  C[Customer<br/>browser]
  V[Vendor<br/>browser, installable PWA]
  subgraph Selly
    WEB[web, Next.js<br/>storefront, chat, checkout,<br/>dashboard]
    CORE[core, Fastify<br/>auth, catalog, stock, orders,<br/>payments, subscriptions]
    AG[agent, Fastify<br/>Selly: chat, tools, vendor inbox]
    DB[(PostgreSQL<br/>schemas core and agent)]
    OBJ[(S3 storage<br/>photos)]
  end
  LLM[LLM provider]
  STRIPE[Stripe<br/>Checkout and Connect]

  C --> WEB
  V --> WEB
  WEB -->|REST, SSE| CORE
  WEB -->|chat| AG
  AG -->|internal API, tools| CORE
  CORE -->|signed events| AG
  CORE --- DB
  AG --- DB
  CORE --> OBJ
  AG --> LLM
  CORE <-->|API, webhooks| STRIPE
  C -->|pays on| STRIPE
```

The agent never touches core's tables: it calls core's internal API with a service token, and only with the tools of its
role (customer or vendor). Core alone creates checkout sessions, confirms payments and changes stock.

| App                        | Port | What it is                                                                             |
| -------------------------- | ---- | -------------------------------------------------------------------------------------- |
| [`apps/web`](apps/web)     | 3000 | Next.js: landing page, storefronts, checkout pages and the vendor dashboard (PWA)      |
| [`apps/core`](apps/core)   | 4000 | Fastify: auth, catalog, orders, Stripe payments and Connect, subscriptions, media      |
| [`apps/agent`](apps/agent) | 4100 | Fastify: Selly, the sales assistant (chat, tools, vendor inbox), several LLM providers |

Shared packages in [`packages`](packages): `db` (Drizzle schema and migrations), `money` (minor units and ISO 4217),
`contracts`, `ui` and `config`.

More detail: [`docs/architecture.md`](docs/architecture.md) and the OpenAPI 3.1 contract [`docs/api.json`](docs/api.json).
The web app proxies `/api/v1/chat/*`, `/api/v1/conversations*` and `/api/v1/assistant*` to the agent, and every other
`/api/v1/*` path to core.

## Scripts

Root `package.json`:

| Script            | What it does                                     |
| ----------------- | ------------------------------------------------ |
| `pnpm dev`        | Runs web, core and agent with hot reload (turbo) |
| `pnpm build`      | Builds every package and app                     |
| `pnpm typecheck`  | Type-checks every package                        |
| `pnpm test`       | Runs every test suite                            |
| `pnpm lint`       | Biome check                                      |
| `pnpm format`     | Biome check with fixes written                   |
| `pnpm infra:down` | `docker compose down`                            |

Per app, with `pnpm --filter <name> <script>`:

| Package        | Scripts                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| `@selly/core`  | `dev`, `build`, `start`, `typecheck`, `test`, `cli` (operator command `account:set-password`)          |
| `@selly/web`   | `dev`, `build`, `start`, `typecheck`, `test`, `demo` (dashboard demo, see `apps/web/scripts/demo.mts`) |
| `@selly/agent` | `dev`, `build`, `start`, `typecheck`, `test`, `eval`, `asr-eval`                                       |

## Security notes

- **Card data never reaches Selly.** Customers pay on Stripe Checkout; vendors are paid through their own Connect
  Express accounts.
- **Payments are proven, not claimed.** An order turns paid only from a verified Stripe webhook or from the reconciler
  reading the Checkout Session. Visiting a "paid" page does nothing. Webhook signatures are checked.
- **Passwords are hashed**, sessions are httpOnly cookies, state-changing requests check the origin, and sensitive
  actions need a recent password check.
- **Least privilege between services.** The agent has a service token, its own database schema and only the tools of the
  role it serves. Plan limits and prices are checked in core.
- **Validated input.** Request bodies are parsed with strict zod schemas, and tests check responses against
  [`docs/api.json`](docs/api.json). Uploads use presigned URLs with type and size limits.
- **Production refuses development secrets** and the fake payment provider.

## Out of scope for now

Refunds, tax calculation (Stripe Tax), multi-currency carts, email verification of new accounts and social login (see
section 8 of the [design](.kiro/specs/stripe-email-auth/design.md)). There is no WhatsApp or Instagram channel yet.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Handover notes for the next developer: [HANDOVER.md](HANDOVER.md). Hackathon
notes: [JUDGES.txt](JUDGES.txt).
