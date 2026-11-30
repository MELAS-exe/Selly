# Selly: architecture

> Product name: **Selly**.
> Status: v0.4. Written for the developers, reviewers and Kiro. v0.4 replaces the v0.3 payment and sign-in design.
> What changed in v0.4: customers pay with Stripe Checkout. Each vendor is paid out through a Stripe Connect Express account. Vendors pay Selly a plan subscription with Stripe Checkout too. Vendors sign in with an email and a password. Money is integer minor units plus an ISO 4217 currency. The UI is English first, with French as a second language.
> Scope: an AI sales agent and micro-storefronts for vendors anywhere Stripe Connect works.
> Contract: [`api.json`](api.json), an OpenAPI 3.1 file with every request and response in full. The spec this version was built from is `.kiro/specs/stripe-email-auth/design.md`.

## 0. How to read this document

- MUST, SHOULD and MAY mark requirements. Everything else explains them.
- Section 1 lists the facts this design depends on, the scope and the non-goals.
- Section 2 summarises every decision, with the alternative it replaces.
- Section 5 is the contract between web, agent and core. [`api.json`](api.json) is its machine-readable form.
- Where this document and the code disagree, the code in `apps/core/src` is the truth. Open an issue or fix the document.

---

## 1. Context and scope

### 1.1 Problem

Small vendors sell through social media and messaging apps. They answer the same questions all day ("is it in stock?", "how much?", "do you have it in a 42?"), track stock by hand across chats, and chase payments by hand: bank transfers, cash on delivery, payment links they build themselves.

Selly gives each vendor a web shop with an assistant that answers those questions and takes card payment. The vendor shares the shop link in the chats and posts they already use. Money goes to the vendor's own Stripe account.

### 1.2 What we build

- **Sales agent on the vendor's website.** A chat on the vendor's storefront answers customers. It checks live stock, quotes the total with delivery, creates the order and opens the payment page. The vendor can take over any chat from the dashboard.
- **Vendor assistant.** The same engine in vendor mode, in a chat inside the dashboard. The vendor uploads a photo and writes "Add these sneakers at 200, 5 pairs, sizes 40 to 44". The catalog is updated after one confirmation.
- **Micro-storefront.** One light web catalog per vendor, shareable in chats and posts.
- **Vendor dashboard.** Mobile-first, installable (PWA): orders, chats, stock, drafts, payouts, billing.
- **Card payments through Stripe Checkout.** The customer pays on a Stripe-hosted page. The charge is a destination charge to the vendor's Stripe Connect Express account. Selly can keep a platform fee (`PLATFORM_FEE_BPS`, 0 by default).
- **Plan subscriptions.** Vendors pay Selly for one of three plans, for 1, 3 or 12 months, with a Stripe Checkout payment to the platform account (§3.7).
- **Email and password accounts.** Passwords are hashed with scrypt. Sensitive actions need the password again (step-up). A forgotten password is reset by an emailed link.
- **International by design.** Any Stripe-supported currency, a UI in English with French as a second language, and no country-specific copy.

### 1.3 Non-goals for the MVP

- Refund flows. A vendor refunds from the Stripe Express dashboard (`POST /vendors/me/payouts/dashboard-link`). Selly records no refund state.
- Tax calculation (Stripe Tax), invoicing duties of vendors, multi-currency carts. A cart has one currency: the vendor's.
- Email verification of new accounts, social login, two-factor authentication.
- WhatsApp and Instagram. They need Meta API access. The chat on the vendor's website is the proof of concept (ADR-15). The agent engine stays channel-agnostic so Meta channels can be added (§3.9).
- Native mobile apps, delivery management, staff accounts, a marketplace across vendors, marketing broadcasts.

### 1.4 Users

| User     | Device and habits                                                                                                       | What they need                                                                                    |
| -------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Vendor   | Phone first, a messaging app open all day. Can finish a Stripe Express onboarding (identity, bank account).             | fewer repetitive questions, accurate stock, paid orders without chasing, a predictable plan price |
| Customer | Phone, opens the shop link from a chat or a post. Pays by card (or any method Stripe Checkout offers for the currency). | quick answers, a familiar payment page, a page that shows the order status                        |

### 1.5 Facts this design depends on

These are properties of Stripe's products at the time of writing. Check the linked documentation before changing the payment code.

| #   | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Consequence for the design                                                                                                                                                                                                                                                                                                                                                                                           | Source                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| F1  | A Checkout Session in `payment` mode takes one or more line items, a success and a cancel URL and an `expires_at` between 30 minutes and 24 hours after creation.                                                                                                                                                                                                                                                                                                                                                                                                                              | An order's session lasts 30 minutes. The code clamps any requested expiry into Stripe's window.                                                                                                                                                                                                                                                                                                                      | [Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create)                              |
| F2  | A destination charge is created on the platform account. `transfer_data.destination` sends the funds to a connected account, and `application_fee_amount` is kept by the platform.                                                                                                                                                                                                                                                                                                                                                                                                             | Orders are destination charges. The platform holds liability for refunds and disputes on them (§14.1).                                                                                                                                                                                                                                                                                                               | [Destination charges](https://docs.stripe.com/connect/destination-charges)                             |
| F3  | An Express-dashboard account is created with the Accounts v2 API (`POST /v2/core/accounts`, `dashboard: express`, `merchant` configuration with `card_payments` and `recipient` configuration with `stripe_balance.stripe_transfers`), onboarded on a Stripe-hosted page reached by a v2 Account Link (`account_onboarding`), and managed by the vendor in the Express dashboard (v2 Account Link, `account_dashboard`). The contact email goes in an account token, which platforms based in France must use. Capability statuses and `requirements.entries` say whether it can take charges. | Onboarding needs no custom forms. Core maps the v2 account to `charges_enabled` (card_payments and stripe_transfers active), `payouts_enabled` (stripe_balance.payouts active), `details_submitted` (terms accepted) and `requirements_due`. The v1 `account.updated` event and the v2 `v2.core.account[...]` thin events keep the local mirror up to date. A shop only takes orders once `charges_enabled` is true. | [Accounts v2](https://docs.stripe.com/connect/accounts-v2)                                             |
| F4  | A webhook endpoint receives events signed with `Stripe-Signature`. The signature covers the exact raw body. Events can arrive twice and out of order.                                                                                                                                                                                                                                                                                                                                                                                                                                          | The webhook route keeps the raw body, verifies the signature with the Stripe SDK and records each event id. A reconciler polls Stripe too, so a missed webhook only delays confirmation.                                                                                                                                                                                                                             | [Webhooks](https://docs.stripe.com/webhooks)                                                           |
| F5  | A request with an `Idempotency-Key` is safe to retry: Stripe returns the first result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Session and account creation use our own payment id or vendor id as the key.                                                                                                                                                                                                                                                                                                                                         | [Idempotent requests](https://docs.stripe.com/api/idempotent_requests)                                 |
| F6  | Amounts are integers in the currency's smallest unit. Zero-decimal currencies (JPY, KRW) take whole units. Three-decimal currencies need extra rounding rules.                                                                                                                                                                                                                                                                                                                                                                                                                                 | `@selly/money` handles two-decimal and zero-decimal currencies only, from the Stripe-supported set.                                                                                                                                                                                                                                                                                                                  | [Currencies](https://docs.stripe.com/currencies)                                                       |
| F7  | Test mode has card `4242 4242 4242 4242` (any future expiry, any CVC) and the Stripe CLI forwards webhooks to a local server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Local and judge demos can run on real Stripe in test mode, or on the in-memory fake provider.                                                                                                                                                                                                                                                                                                                        | [Testing](https://docs.stripe.com/testing), [Stripe CLI](https://docs.stripe.com/stripe-cli)           |
| F8  | Meta's rules for business messaging (24-hour window, approved templates, bans on general-purpose bots) change often.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Not relevant while the chat lives on the vendor's website. Re-check them before building a Meta adapter (§3.9).                                                                                                                                                                                                                                                                                                      | [Meta platform policy](https://developers.facebook.com/docs/messenger-platform/policy/policy-overview) |

### 1.6 What changed from v0.3

| Before (v0.3)                                                                        | Now (v0.4)                                                                                                | Why                                                                           |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Customers paid a crypto invoice created on the vendor's own account at a third party | Customers pay on Stripe Checkout, funds go to the vendor's Stripe Connect Express account                 | One payment rail that works for customers without special software            |
| Settlement came from provider notifications, confirmed by a direct lookup            | Settlement comes from a signed Stripe webhook, backed by a reconciler that retrieves the Checkout Session | Same idea (a direct read of the provider's state decides), different provider |
| Prices in a local currency or a crypto unit, with a stored exchange-rate quote       | Prices in the vendor's currency as integer minor units, no exchange rate                                  | One currency per shop, nothing to convert                                     |
| Vendors signed in with a cryptographic key and a signed challenge                    | Email and password, scrypt, step-up with the password                                                     | Familiar, no extra software                                                   |
| Subscriptions paid with prepaid crypto invoices                                      | Subscriptions are Stripe Billing subscriptions (Checkout, invoices, Customer Portal)                      | Stripe renews, retries and invoices                                           |
| French first                                                                         | English first, `t(fr, en)` for French                                                                     | International audience                                                        |

---

## 2. Decisions

Each decision names the alternative we did not take and why. Full records can go in `docs/adr/`.

| ID     | Decision                                                                                                                                                                                                                                                                                                                                                          | Instead of                                                     | Why                                                                                                                  |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| ADR-01 | TypeScript everywhere on Node.js 24, in one pnpm monorepo with a shared contract package                                                                                                                                                                                                                                                                          | A Python agent with a Node core                                | One language and shared types between web, agent and core. The official Stripe SDK is first-class in TypeScript.     |
| ADR-02 | Three deployables (web, core, agent) and one PostgreSQL, with separate schemas and database roles for core and agent                                                                                                                                                                                                                                              | Microservices, or a single monolith                            | Keeps ownership clear and the database single.                                                                       |
| ADR-03 | Vendor identity is an email and a password. Passwords are hashed with scrypt (N=2^15, r=8, p=3, per-password salt, parameters stored in the hash). Sessions are httpOnly cookies. A step-up (the password again, valid 10 minutes) guards sensitive actions.                                                                                                      | Magic links only; SMS codes; third-party identity providers    | No dependency on a third party for sign-in. Step-up protects payout changes if a session is stolen.                  |
| ADR-04 | Money is `{amount, currency}`: an integer in minor units plus an ISO 4217 code. A shop prices in one currency.                                                                                                                                                                                                                                                    | Floats; a per-product currency                                 | No rounding bugs, and a cart has one total.                                                                          |
| ADR-05 | Customers pay on Stripe Checkout. An order is a destination charge to the vendor's Connect Express account, with an optional platform fee.                                                                                                                                                                                                                        | Taking payment on our own form; separate charges and transfers | Stripe hosts the payment page and handles card data, so Selly never sees card numbers (PCI scope stays small).       |
| ADR-06 | An order is paid only when Stripe says its Checkout Session is paid: from a signed webhook, or from the reconciler's own `retrieve` call. Both end in the same idempotent settlement keyed by `(provider, provider_session_id)`. A plan period is paid when Stripe says its invoice is paid (`invoice.paid`), or when the reconciler re-reads the subscription.   | Trusting the browser's return to the success URL               | One source of truth per payment.                                                                                     |
| ADR-07 | `PAYMENT_PROVIDER=fake` replaces Stripe with an in-memory provider for development, tests and demos. `stripe` is the production setting. Core refuses to start in production with `fake`.                                                                                                                                                                         | Mocking Stripe in each test                                    | The whole flow can be shown and tested with no account and no network.                                               |
| ADR-08 | PostgreSQL 18 for everything in the MVP: data, outbox, pub/sub (LISTEN/NOTIFY), search (full text and `pg_trgm`). One process, the job leader, runs background work.                                                                                                                                                                                              | Redis, a job queue service and a search engine                 | Fewer moving parts.                                                                                                  |
| ADR-09 | Server-Sent Events for live updates (dashboard, checkout, chat), with polling as fallback                                                                                                                                                                                                                                                                         | WebSockets                                                     | The traffic is server to client only. SSE reconnects by itself and passes through proxies more easily.               |
| ADR-10 | Every client is a React 19 web app: Next.js (App Router, server components) with Tailwind CSS v4. One app serves the storefront, the checkout, the chat widget and the dashboard PWA.                                                                                                                                                                             | Separate apps per surface                                      | One skill set and one component library (`packages/ui`). Server rendering gives shared product links a preview card. |
| ADR-11 | One agent loop with tool calling over a provider SDK, behind a provider-agnostic interface, with a scripted provider for tests                                                                                                                                                                                                                                    | Agent frameworks                                               | Easier to debug, test and keep within budget.                                                                        |
| ADR-12 | Products extracted from photos stay drafts until the vendor confirms them.                                                                                                                                                                                                                                                                                        | Writing straight to the catalog                                | Vision models misread prices and quantities.                                                                         |
| ADR-13 | Stock is reserved when the order is created and released when the order expires or is cancelled.                                                                                                                                                                                                                                                                  | Checking stock only at payment                                 | Small vendors have one to five units. Overselling is worse than a short hold.                                        |
| ADR-14 | The business model is a plan subscription in three tiers (Starter, Pro, Business), billed every 1, 3 or 12 months by a Stripe Billing subscription on the platform account (Checkout in `subscription` mode, Stripe Invoicing, the Customer Portal). A 14-day Pro trial needs no card. An optional per-order platform fee (`PLATFORM_FEE_BPS`) is off by default. | Prepaid one-off periods; our own proration and renewals        | Stripe handles renewals, retries, invoices, proration and cancellation. Core only mirrors plan, period and status.   |
| ADR-15 | The sales agent runs in a chat widget on the vendor's storefront. Agent logic sits behind a `ChannelAdapter` interface, and the web chat is the first adapter.                                                                                                                                                                                                    | WhatsApp and Instagram first                                   | Meta API access is not available. The web chat proves the agent, the payment and the handoff end to end.             |
| ADR-16 | UI text is English by default. French is a second language through `t(fr, en)`. No country-specific copy.                                                                                                                                                                                                                                                         | French first                                                   | International audience.                                                                                              |

---

## 3. System overview

### 3.1 At a glance

```
   Customers                                   Vendors
   browser: storefront, chat, checkout         browser: dashboard PWA
        │                                          │
        ▼                                          ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ web (React, Next.js) behind a CDN                           │
 │ storefront · chat widget · checkout · dashboard · pricing   │
 └──────────┬───────────────────────────────────┬──────────────┘
            │ chat: REST + SSE                  │ REST + SSE
            ▼                                   ▼
 ┌────────────────┐   internal REST    ┌──────────────────────────┐
 │ agent          │ ─────────────────▶ │ core                     │
 │ chat sessions  │ ◀──── events ───── │ auth, catalog, stock     │
 │ LLM loop       │   (signed HTTP)    │ orders, payments         │
 │ vision, ASR    │                    │ payouts, subscriptions   │
 └───────┬────────┘                    └───┬───────────┬──────────┘
         │                                 │           │ HTTPS + webhooks
         ▼                                 │           ▼
  LLM provider,                            │     ┌──────────────────────┐
  speech to text                           │     │ Stripe               │
                                           │     │ Checkout, Connect    │
                                           │     │ Express accounts     │
                                           ▼     └──────────────────────┘
                              PostgreSQL (schemas core, agent)
                              Object storage (images, audio)
```

Money path of an order: customer's card → Stripe Checkout (platform account) → destination charge → vendor's Express account (minus the platform fee) → vendor's bank account.

### 3.2 Components and owners

| Component            | Responsibilities                                                                                                                                                                                  | Talks to                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `apps/web`           | storefront `/s/{slug}`, chat widget, checkout and order page `/c/{token}`, dashboard PWA `/app`, public pages (`/pricing`, `/help`, `/forgot-password`, `/reset-password`)                        | core (public and vendor API, SSE), agent (chat)    |
| `apps/agent`         | chat sessions, conversation store, agent loop and tools, vendor assistant, product extraction from photos, voice transcription, human handoff, quota checks                                       | LLM, speech to text, core (internal API)           |
| `apps/core`          | accounts and sessions, vendors, catalog, inventory ledger, orders, payments, payouts (Connect), subscriptions and plan limits, media, outbox, SSE, notifications; public, vendor and internal API | PostgreSQL, object storage, Stripe, agent (events) |
| core background work | reconciler, reservation expiry, late-payment check, outbox dispatcher, subscription status job, image processing. Runs on one process at a time (the job leader, §3.5)                            | same codebase as core                              |
| `packages/contracts` | shared types, error codes, the Zod schemas the API validates with                                                                                                                                 | everyone                                           |
| `packages/money`     | `@selly/money`: minor units, ISO 4217 exponents, formatting, platform fee arithmetic                                                                                                              | core, agent, web                                   |
| `packages/db`        | Drizzle schemas for `core` and `agent`, migrations, plan seed                                                                                                                                     | core, agent                                        |

### 3.3 Technology stack

| Layer                | Choice                                                                                                                      | Notes                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Language and runtime | TypeScript (strict), Node.js 24                                                                                             | one toolchain                                                      |
| Monorepo             | pnpm workspaces, Turborepo                                                                                                  | cached builds and tests                                            |
| HTTP servers         | Fastify 5, Zod, `@fastify/multipart`, `@fastify/rate-limit`, `@fastify/helmet`                                              | the same Zod schemas validate requests                             |
| Contracts            | `docs/api.json` by hand, validated in tests (`assertContract`)                                                              | §5.4                                                               |
| Database             | PostgreSQL 18 (`uuidv7()`, full-text search, `pg_trgm`, `unaccent`, `citext`)                                               | managed, with point-in-time recovery                               |
| ORM and migrations   | Drizzle ORM, drizzle-kit                                                                                                    | one fresh migration history                                        |
| Live updates         | PostgreSQL LISTEN/NOTIFY to SSE                                                                                             | LISTEN needs a direct connection                                   |
| Payments             | the official `stripe` npm package behind a `PaymentProvider` interface, plus an in-memory `FakePaymentProvider`             | §3.6                                                               |
| Passwords            | `node:crypto` scrypt                                                                                                        | §3.10                                                              |
| Email                | `EMAIL_PROVIDER` = `none`, `log` (printed, for development) or `resend`                                                     | password reset links, alert address codes, alerts                  |
| Web                  | React 19, Next.js (App Router), Tailwind CSS v4, TanStack Query for the dashboard, Serwist for the service worker, Web Push | §3.4                                                               |
| Images               | `sharp` at upload: re-encode, strip EXIF, three widths, WebP and AVIF                                                       | public variants served through the CDN                             |
| Object storage       | S3-compatible: Cloudflare R2 or similar in production, RustFS locally                                                       | private bucket for originals and audio, public bucket for variants |
| LLM                  | provider SDK behind an `LlmProvider` interface; a fast multimodal model with tool calling                                   | chosen by evaluation (§12.4)                                       |
| Speech to text       | `AsrProvider` interface                                                                                                     | quality measured first                                             |
| Observability        | pino JSON logs with redaction, OpenTelemetry, error tracking                                                                | §11                                                                |
| Lint and format      | Biome                                                                                                                       | one fast tool                                                      |
| Tests                | Vitest (core runs on PGlite with the fake provider), fast-check, Playwright                                                 | §13                                                                |

### 3.4 Web app

One Next.js app, four surfaces, all React.

| Route                                                              | Rendering                                                                                                   | Caching                                | Client JavaScript                                            |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| `/`, `/pricing`                                                    | server-rendered, static                                                                                     | CDN 5 min                              | none                                                         |
| `/help`                                                            | server-rendered, static                                                                                     | CDN 1 h                                | none                                                         |
| `/s/{slug}` storefront                                             | server components                                                                                           | CDN 30 s, stale-while-revalidate 5 min | cart and chat widget, loaded after first interaction or idle |
| `/s/{slug}/p/{product}` product                                    | server components, with OpenGraph tags                                                                      | same                                   | variant picker, add to cart                                  |
| `/s/{slug}/cart` cart                                              | server-rendered shell with a client component; the cart lives in `localStorage` and the server re-prices it | none                                   | cart                                                         |
| `/c/{token}` checkout and order page                               | server-rendered, `noindex`, never cached                                                                    | none                                   | pay button, SSE status                                       |
| `/app/*` dashboard                                                 | PWA shell with client components                                                                            | static assets only                     | dashboard                                                    |
| `/app/login`, `/app/signup`, `/forgot-password`, `/reset-password` | server-rendered shell                                                                                       | none                                   | plain forms                                                  |
| `/dev/fake-checkout/{session}`                                     | development only, reads core's `/api/v1/dev/fake-checkout/{session}`                                        | none                                   | pay button                                                   |

Dashboard sections: orders (`/app/orders`), catalog (`/app/catalog`), drafts (`/app/drafts`), conversations (`/app/conversations`), assistant (`/app/assistant`), payouts (`/app/payouts`), billing (`/app/billing`), settings (`/app/settings`), security (`/app/security`).

- **Progressive enhancement.** Catalog and product pages work without JavaScript. Add to cart falls back to a form post. The chat needs JavaScript. Without it, the page shows the vendor's optional contact phone number.
- **Payment.** The order page shows the order summary and a button, "Pay securely with Stripe". The button POSTs `/api/v1/checkout/{token}/session` and redirects the browser to the returned `checkout_url`. Stripe sends the customer back to `/c/{token}?paid=1`, where the page polls `/status` (and listens to SSE) until the order is `paid`.
- **Order page.** `/c/{token}` stays valid after payment and shows the order status (paid, fulfilled). It replaces the status messages a messaging app would have carried.
- **Chat widget.** A floating button on storefront and product pages, loaded lazily (§3.8).
- **Money formatting.** Every amount goes through `formatMoney(amount, currency, locale)`. There are no hand-written currency symbols.
- **Language.** English by default. `t(fr, en)` returns French when the locale starts with `fr`. Copy never names a country.
- **Dashboard.** Installable PWA with Web Push for paid orders, new chats, payout changes and renewal reminders. A worker on the job leader turns notifications into alerts: Web Push to every browser the vendor registered, and email alerts on Pro and Business when the vendor confirmed an alert address. Each notification is claimed before sending, so it is sent at most once. Offline, the dashboard shows a cached shell and read-only lists. Changes need the network.
- **Service worker rule.** It caches hashed static assets and an offline shell only. It never caches server-component payloads or API responses.
- **JavaScript budget.** 150 KB gzip for the storefront (§10). Keep it with server components, dynamic imports for chat and cart, and no client-side data libraries on public pages.

### 3.5 Core modules

| Module          | Owns                                                                                             | Main operations                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`          | accounts (`vendor_accounts`), password resets, vendor sessions                                   | sign up, log in, log out, step-up, forgot, reset and change password, list and end sessions, introspect a session for the agent                                            |
| `vendors`       | vendors, shop settings, alert settings                                                           | create the shop, update it, profile for the agent, alert address by email                                                                                                  |
| `payouts`       | `stripe_accounts` (a mirror of the vendor's Connect account)                                     | state, onboarding link, Express dashboard link, account event mirroring (v1 `account.updated`, v2 thin events)                                                             |
| `catalog`       | products, variants, images, categories                                                           | create, update, search (full text and trigram), store view                                                                                                                 |
| `inventory`     | stock columns, inventory movements, drafts                                                       | reserve, release, commit, adjust, photo drafts: the only writer of stock                                                                                                   |
| `orders`        | orders, order items, customers                                                                   | quote, create, create a Checkout Session, cancel, fulfil, expire, metrics                                                                                                  |
| `payments`      | `payments` (one row per Checkout Session of an order), `stripe_events`, the `PaymentProvider`    | create a session, settle, expire, reconcile, late payments, webhook handling                                                                                               |
| `subscriptions` | plans, subscriptions, `billing_customers`, `subscription_invoices`, usage counters, trial claims | start a trial, create the plan Checkout and the Customer Portal session, mirror Stripe subscriptions and invoices, grace and suspension, enforce plan limits, report usage |
| `media`         | uploads                                                                                          | presign, process with sharp                                                                                                                                                |
| `events`        | outbox, vendor notifications, SSE                                                                | publish after commit, dispatch to the agent, the vendor's live stream (7 days kept), Web Push registration, alerts by Web Push and email                                   |

Boundary rules:

- Only `inventory` writes stock columns.
- Only the `PaymentProvider` implementations talk to Stripe. Everything else goes through `ctx.payments`.
- Only `subscriptions` writes subscription state, and every other module asks it for limits through a service interface.
- Modules call each other through service interfaces, never through each other's tables.

**Job leader.** HTTP requests are served by every core process. Background work (reconciler, outbox dispatcher, subscription job, late-payment check) runs on one process only: the one that holds a session-level PostgreSQL advisory lock on a dedicated connection. Another process takes over within seconds when it stops.

### 3.6 Payments with Stripe

**The provider interface.** Core talks to Stripe through one interface (`ctx.payments`, in `apps/core/src/modules/payments/provider.ts`):

```ts
interface PaymentProvider {
  readonly name: 'stripe' | 'fake';
  createCheckout(r: CheckoutRequest): Promise<{ sessionId: string; url: string; expiresAt: Date }>;
  lookupCheckout(sessionId: string): Promise<{
    status: 'open' | 'paid' | 'expired';
    paymentIntentId?: string;
    amount?: number;
    currency?: string;
  }>;
  expireCheckout(sessionId: string): Promise<void>;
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
  parseWebhook(rawBody: Buffer, signature: string | undefined): StripeEventLike; // throws on a bad signature
}
```

`StripePaymentProvider` wraps the official SDK (two automatic network retries, 15 s timeout). `FakePaymentProvider` keeps sessions in memory, answers `${APP_BASE_URL}/dev/fake-checkout/<session>` URLs, treats every vendor as fully onboarded and has no webhooks. `PAYMENT_PROVIDER` selects one (default `fake`). With `stripe`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are required at startup. With `fake`, production startup is refused unless `ALLOW_DEV_SECRETS` is set.

**Creating the session.** `POST /api/v1/checkout/{token}/session` (idempotent per order):

1. Load the order by its public token. It must be `pending_payment`, or `expired`. The shop must be open for orders (`STORE_PAUSED`, `ORDERS_NOT_OPEN`).
2. If a live pending payment exists for a `pending_payment` order, return it (200).
3. Otherwise require the vendor's Express account to be able to take charges (`PAYMENT_UNAVAILABLE` if not). A stored "not enabled" is checked once against Stripe, in case the account webhook has not arrived.
4. Compute the platform fee: `applyBps(total, PLATFORM_FEE_BPS)`, half-up rounding.
5. Create the session in `payment` mode, outside any database transaction (stock is never held while waiting on the network): one line item (`price_data`, the order description, `unit_amount` = order total), `client_reference_id` and metadata `{kind: 'order', reference: payments.id}`, `customer_email` when the customer gave one, `transfer_data.destination` = the vendor's account and `application_fee_amount` = the fee. The session expires after 30 minutes. The Stripe idempotency key is `checkout-<payments.id>`. If Stripe fails, the caller gets `PAYMENT_UNAVAILABLE` with `Retry-After` and nothing was held.
6. In one transaction, lock the order. An `expired` order reserves its stock again (`OUT_OF_STOCK` if it is gone). Older pending payments are cancelled. The `payments` row is inserted (`provider`, `provider_session_id`, `checkout_url`, `amount`, `currency`, `application_fee_amount`, `status = 'pending'`, `expires_at`) and the order goes back to `pending_payment` with its reservation extended to the session's expiry plus 2 minutes.
7. The older sessions are ended at Stripe. If the transaction fails (no stock, paid meanwhile), the new session is ended instead.

**Settlement.** One function (`settlePayment`) serves the webhook, the reconciler and the fake provider's "pay" route. It is keyed by `(provider, provider_session_id)` and checks that the amount and currency Stripe charged equal what was asked for. In one transaction it marks the payment `paid`, moves the order to `paid` (or sets the `attention` flag, §4.4), commits stock, writes an audit record and writes the outbox event `order.paid`. A second call finds the payment already paid and changes nothing. After the commit, `NOTIFY` wakes SSE subscribers (order page, dashboard).

**Webhooks.** `POST /api/v1/webhooks/stripe` has its own raw-body JSON parser, no cookie and no Origin check. The route:

1. Requires the `Stripe-Signature` header and verifies it with the SDK against `STRIPE_WEBHOOK_SECRET`. A bad signature answers 401.
2. Inserts the event id into `stripe_events` (`on conflict do nothing`). A duplicate answers 200 with `duplicate: true` and does nothing. If handling fails, the claim is released so Stripe's retry runs it again.
3. Handles `checkout.session.completed` and `checkout.session.async_payment_succeeded` (an order session when `payment_status` is `paid`: settle the order payment; a `subscription` mode session: read the subscription and link it to the vendor), `checkout.session.expired` (expire the payment and, for orders, the order), `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted` (Selly's plan subscriptions, §3.7) and `account.updated` (mirror the account into `stripe_accounts`). Other types are acknowledged and ignored.

**Reconciler.** Because webhooks can be lost or late (F4), the job leader runs a reconciler every `RECONCILE_INTERVAL_MS` (5 s by default): for each pending order payment it calls `lookupCheckout` and settles or expires it, and for each plan subscription whose paid period ended in the last day (and that nothing wrote to for 30 minutes) it calls `retrieveSubscription` and mirrors the result. Pending payments of an order whose provider cannot be reached keep the order alive for up to 30 minutes past its deadline. A second job (`LATE_PAYMENT_INTERVAL_MS`, 10 minutes by default) looks again at order payments that expired or were cancelled in the last 24 hours, so a customer who paid on an old session is still recorded (§4.4).

**Local testing.** With `PAYMENT_PROVIDER=stripe` and test keys, run `stripe listen --forward-to localhost:4000/api/v1/webhooks/stripe` and put the printed signing secret in `STRIPE_WEBHOOK_SECRET`. Use card `4242 4242 4242 4242`. With `PAYMENT_PROVIDER=fake`, core serves `GET /api/v1/dev/fake-checkout/{session}` and `POST /api/v1/dev/fake-checkout/{session}/pay` (only outside production), and the web app shows a stand-in checkout page.

### 3.7 Connect Express payouts and subscriptions

**Connect Express onboarding.** Each vendor gets at most one connected account (`stripe_accounts`, unique per vendor):

1. `POST /api/v1/vendors/me/payouts/onboarding` needs a step-up. The first call creates the Express account (`card_payments` and `transfers` capabilities, the vendor's account email, the country from the body or `STRIPE_CONNECT_COUNTRY_DEFAULT`, metadata with the vendor id; idempotency key `account-<vendor id>`) and stores it. Every call returns a fresh Account Link URL.
2. The browser goes to Stripe, the vendor enters identity and bank details, and Stripe returns to `/app/payouts?return=1` (or `?refresh=1` when the link expired).
3. `account.updated` webhooks update `charges_enabled`, `payouts_enabled`, `details_submitted` and `requirements_due`. `GET /api/v1/vendors/me/payouts` also refreshes from Stripe on each call.
4. The payout status is `not_started` (no account), `pending` (details not submitted), `active` (charges and payouts enabled) or `restricted` (submitted, but Stripe disabled something until more information arrives). A change publishes the dashboard event `payouts.updated`.
5. The vendor opens the Express dashboard with `POST /api/v1/vendors/me/payouts/dashboard-link`.

A shop without `charges_enabled` is published (when its plan is running) and answers questions, but takes no orders: `ordering.reason = payouts_missing`, and order creation answers `ORDERS_NOT_OPEN`. With the fake provider every vendor counts as onboarded.

**Platform fee.** `PLATFORM_FEE_BPS` (0 to 3000, default 0) is applied to the order total as Stripe's `application_fee_amount`. It is stored on the `payments` row so it stays correct if the setting changes later.

**Plans.** Prices are stored in `core.plans` in the platform currency (`PLATFORM_CURRENCY`, USD by default) as minor units. The seed is:

|                                      | Starter                       | Pro                           | Business                          |
| ------------------------------------ | ----------------------------- | ----------------------------- | --------------------------------- |
| For                                  | a vendor testing online sales | an active shop                | a busy shop with a large catalog  |
| 1 month                              | 9.00                          | 29.00                         | 79.00                             |
| 3 months (5 % off)                   | 25.65                         | 82.65                         | 225.15                            |
| 12 months (2 months free)            | 90.00                         | 290.00                        | 790.00                            |
| Products                             | 30                            | 200                           | 1,000                             |
| Orders and payments                  | unlimited                     | unlimited                     | unlimited                         |
| Agent replies per month              | 300                           | 1,500                         | 6,000                             |
| Photo-to-product drafts per month    | 10                            | 100                           | 500                               |
| Voice notes understood by the agent  | no                            | yes                           | yes                               |
| Alerts                               | dashboard and Web Push        | plus email                    | plus email                        |
| "Powered by Selly" badge on the shop | shown                         | hidden                        | hidden                            |
| Chat on the vendor's own domain      | no                            | no                            | yes, planned after the MVP (§3.8) |
| Support                              | help pages                    | a reply within 2 working days | a reply within 1 working day      |

Amounts are in the platform currency (USD by default). The limits follow the cost of the agent: with about 0.004 per agent reply (an assumption §8.7 must measure), a Pro shop that uses all 1,500 replies costs about 6 against 29 of income. Plan prices live in the database. A price change applies to new payments only.

**Trial.** Every new shop can start a 14-day Pro trial, without paying and without a payout account. One trial per account email (`core.trial_claims`) and one per shop (`TRIAL_ALREADY_USED`). During the trial the vendor uses the whole dashboard.

**Lifecycle** (state machine in §4.4):

- `trialing` or `active`: everything on. Reminders go out 7, 3 and 1 days before the end (dashboard, Web Push, email when the vendor has that alert on).
- `grace`: 7 days after the end of a paid period, everything still on, with a banner. An unpaid trial has no grace: it is `suspended` as soon as it ends.
- `suspended`: the shop link shows a closed page only (`STORE_PAUSED`), it takes no new orders, the chat is off, and the dashboard stays open so the vendor can renew and read orders. Orders created before suspension can still be paid, because the money goes to the vendor. Data is kept for 90 days.
- A payment at any time returns the subscription to `active`.

**Paying for a plan.** One Checkout Session per request, on the platform account (no destination):

1. The vendor picks a plan and a period. `POST /api/v1/vendors/me/subscription/checkout` (idempotent, `Idempotency-Key` required) reads the period price from `plans`, creates (once per vendor) a Stripe Customer with the account email and `metadata.vendor_id`, stored in `billing_customers`, and creates a Checkout Session in `subscription` mode on the platform account: inline `price_data` (`unit_amount` = the period price, `recurring` = `month` x 1 or 3, or `year` x 1 for 12 months, product "Selly <plan>"), `client_reference_id` = the vendor id, `metadata` and `subscription_data.metadata` (`kind`, `vendor_id`, `plan_id`, `months`), `allow_promotion_codes`. It answers `{checkout_url}`. A vendor whose Stripe subscription is still running gets `ALREADY_SUBSCRIBED` and uses the portal. Subscribing ends the free trial: the days left are not carried over.
2. The dashboard redirects to `checkout_url`. Stripe returns the vendor to `/app/billing?paid=1`, which reads the subscription again until it is `active`.
3. `checkout.session.completed` links the Stripe subscription and customer to the vendor; `invoice.paid` extends the period from the invoice line and adds a row to `subscription_invoices` (with Stripe's `hosted_invoice_url` and `invoice_pdf`). Both notify `subscription.updated` for the dashboard and write the outbox event `entitlements.changed` for the agent.
4. Stripe charges every period by itself. A declined card: `invoice.payment_failed` puts the subscription in `grace` (7 days counted from the end of the paid period, the period is not extended) while Stripe retries; `invoice.paid` reopens it, `customer.subscription.deleted` (or `unpaid`) suspends it.

**Changing the subscription.** Payment method, plan change, cancellation (at the end of the period) and the invoice list are done in the Stripe Customer Portal: `POST /api/v1/vendors/me/subscription/portal` (needs a step-up, like payouts onboarding) returns `{url}`. If the platform has no default portal configuration, core creates one through the API (payment method update, invoice history, cancel at period end, customer update) and uses it. Plans use inline prices, so the portal does not offer a plan switch (`subscription_update` needs catalog prices): until Selly keeps a Stripe product catalog, switching plan means cancelling and subscribing again, or the operator changing the subscription in the Dashboard (core maps the new price back to a plan by amount, currency and interval).

**Rules.**

- Core trusts a price only when it matches a `plans` row: an invoice by its `subtotal` (before discounts, so promotion codes work), a subscription by its recurring price. Otherwise the event is refused and audited.
- The period always comes from Stripe (the invoice line, then the subscription item). A late or repeated event never shortens a period that is already paid, except that a payment failure counts the grace days from the end of the period that was paid.
- Every paid invoice extends the period, in any order of events. No money is kept without service in return.
- `cancel_at_period_end` keeps the plan until `current_period_end`; the renewal reminders (7, 3, 1 days) are sent only for a trial or a subscription that will not renew.

**Limits.** `subscriptions` answers limit questions for the other modules:

- Products: core refuses a new product past the limit (`PLAN_LIMIT_REACHED`, 409).
- Agent replies and photo drafts: counted per calendar month in UTC (`core.usage_counters`). The agent asks for the entitlements before each turn (cached 60 seconds) and reports usage after it. At 100 % the agent stops: customers get a fixed reply that passes the message to the vendor, and the vendor is alerted. The storefront, checkout and orders are never limited. A customer can always pay.
- Features such as voice notes and email alerts are flags in `plans.limits`.

### 3.8 Chat on the vendor's website

The proof of concept answers customers in a chat on the vendor's own storefront (ADR-15, §3.9).

- **Session.** The widget calls `POST /api/v1/chat/sessions` with the store slug. The server returns an opaque bearer token (128 bits, stored hashed), which the widget keeps in `localStorage`. The token identifies the conversation. The browser never sends a vendor id: the agent derives the vendor from the slug at session creation. A session expires after 30 days without activity.
- **Messages.** The widget posts a message (`POST /api/v1/chat/messages`, with a `client_message_id` for idempotency) and gets `202`. The agent's reply, and any vendor reply, arrive on the SSE stream `GET /api/v1/chat/events`. If the stream drops, the widget polls `GET /api/v1/chat/messages?after=`. A message that arrives while a turn is running waits and is merged into the next turn.
- **Replies are rich.** A reply has text, optional product, cart or order cards, and quick replies. A card carries a link to the product page or the checkout. The checkout opens in the same tab.
- **Payment status in the chat.** When core sends `order.paid`, the agent adds a system message to the conversation ("Payment received. Order A7K2 confirmed.").
- **Handoff.** The agent can hand off (§8.4). The vendor sees the chat in the dashboard inbox (Web Push and a banner), writes in the thread, and the customer sees the vendor's name next to the messages. While the vendor is active the bot stays silent (§6.6).
- **Contact.** The vendor can set an optional public phone number (`contact_phone_e164`). The storefront shows it as a plain link. This needs no messaging API.
- **Abuse.** Rate limits per IP and per token, 1,000 characters per message, 30 turns per hour per conversation, and a daily token budget per vendor (§8.4).
- **Embedding later.** The Business plan promises the chat on the vendor's own domain. The widget is built for it: bearer token in a header (no third-party cookies), CORS on the chat endpoints, a separately served bundle. It is not in the MVP.

### 3.9 Perspectives

Messaging channels are deliberately outside the MVP. The design keeps a door open.

**WhatsApp and Instagram.** They return when Meta API access is available. The agent engine, the tools and the conversation store do not depend on the web chat. Each channel is an adapter:

```ts
export interface ChannelAdapter {
  readonly channel: 'web' | 'whatsapp' | 'instagram';
  /** Turn a provider payload or an HTTP request into one normalised message. */
  normalise(input: unknown): Promise<NormalisedMessage | null>;
  /** Render one agent reply for this channel and send it. */
  send(conversation: ConversationRef, reply: AgentReply): Promise<{ providerMessageId?: string }>;
  /** Reply window of the channel in hours: 24 for Meta, none for the web. */
  readonly windowHours?: number;
}
```

What returns with a Meta adapter: webhook ingestion with signature checks, the 24-hour window and approved templates for order updates, human takeover detection and a platform assistant number for vendor commands. The conversation tables already have a `channel` column.

**Stripe Billing, Stripe Tax and refunds.** Natural next steps for the payment layer (§14.3): recurring plans through Stripe Billing, tax through Stripe Tax, and a refund action in the dashboard that calls the Refunds API.

### 3.10 Accounts, sessions and password reset

**Accounts.** `vendor_accounts` holds `email` (case-insensitive, unique), `password_hash`, and a nullable unique `vendor_id`. An account signs up first and creates its shop afterwards (`POST /api/v1/vendors`), so `vendor` is `null` in the auth responses until then.

**Passwords.** `scrypt$N=32768,r=8,p=3$<salt>$<key>`: the cost parameters and a 16-byte random salt travel with the hash, so the cost can be raised later without breaking old hashes. Passwords are NFKC-normalised, 10 to 128 characters. Verification compares in constant time, and a malformed stored hash never matches. A login for an unknown email still performs a hash, so timing does not reveal which emails exist, and both failures answer the same `INVALID_CREDENTIALS`. Sign-up, login, step-up and the password routes allow 20 requests a minute per IP.

**Sessions.** A random 256-bit token is stored hashed (`vendor_sessions.token_hash`) and sent as the `selly_session` cookie (httpOnly, Secure outside development, SameSite=Lax, 30 days, rolling). Every state-changing request needs the app's `Origin` header (`FORBIDDEN` otherwise). `GET /api/v1/auth/sessions` lists the account's devices; ending your own session signs you out, ending another device needs a step-up.

**Step-up.** `POST /api/v1/auth/step-up` re-checks the password and sets `step_up_at`. For the next 10 minutes sensitive actions pass: starting payout onboarding and ending another device's session. Without it they answer `STEP_UP_REQUIRED` (403).

**Password reset.** `POST /api/v1/auth/password/forgot` always answers 202. When the address has an account, an email carries `${APP_BASE_URL}/reset-password?token=...`. The token is random, stored hashed (`password_resets.token_hash`), valid for 1 hour, usable once, with a one-minute cooldown per account. The email is sent in the background so its delay does not reveal whether the account exists. `POST /api/v1/auth/password/reset` sets the new password and revokes every session of the account (`RESET_TOKEN_INVALID`, 410, for a used or expired token). `POST /api/v1/auth/password/change` needs the current password and revokes the other sessions.

**The agent's view.** The agent never sees passwords or cookies it cannot check. For the inbox and the assistant it sends the cookie to `POST /internal/v1/sessions/introspect`, which answers `{valid, vendor_id, account_id, email, step_up_expires_at}`.

---

## 4. Domain model

### 4.1 Glossary

| Term                                     | Meaning                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account                                  | an email and password. Signs in. Owns at most one shop.                                                                                                |
| Vendor                                   | a shop: slug, display name, currency, locale, settings.                                                                                                |
| Money                                    | `{amount, currency}`: an integer in minor units and an ISO 4217 code.                                                                                  |
| Variant                                  | a sellable option set of a product ("size 42, black") with its own stock and optional price.                                                           |
| Order                                    | a cart that became a purchase. `number` (4 characters, unique per vendor, for example `A7K2`) and `public_token` (a long random string used in links). |
| Payment                                  | one Stripe Checkout Session of an order. An order has one or more payments over time.                                                                  |
| Connected account                        | the vendor's Stripe Express account that receives the money.                                                                                           |
| Plan, subscription, subscription invoice | what a vendor buys from Selly (a Stripe Billing subscription), its state, and the Stripe invoices of each period.                                      |
| Outbox                                   | rows written in the same transaction as a change, delivered to the agent and the dashboard after the commit.                                           |
| Entitlements                             | what a vendor's plan allows now, read by the agent.                                                                                                    |
| Conversation, mode                       | a chat between a customer and the shop. `bot`, `human` or `paused`.                                                                                    |
| Draft                                    | a product extracted from a photo, waiting for the vendor's confirmation.                                                                               |

### 4.2 Main entities

```
 vendor_accounts 1───0..1 vendors 1───* products 1───* product_variants
        │                    │  │                        │
        │ 1                  │  └──* orders 1───* order_items ──▶ variant
        ▼ *                  │         │  └──* payments (Checkout Sessions)
 vendor_sessions             │         └──1 customers
 password_resets             ├──0..1 stripe_accounts (Connect Express mirror)
                             ├──0..1 subscriptions ──▶ plans
                             │            └──* subscription_invoices
                             └──* vendor_notifications, push_subscriptions
 stripe_events (webhook idempotency)   outbox (events for the agent)
 inventory_movements, product_drafts, usage_counters, trial_claims, idempotency_keys, audit_log
```

### 4.3 Tables

The authoritative definition is `packages/db/src/core/schema.ts` (core) and `packages/db/src/agent/schema.ts` (agent). The tables that changed meaning in v0.4:

| Table                          | Notes                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vendor_accounts`              | `id`, `email` (citext, unique), `password_hash`, `vendor_id` (nullable, unique), `created_at`, `last_login_at`                                                                                                                                                                                              |
| `password_resets`              | `account_id`, `token_hash` (unique), `expires_at`, `used_at`, `created_at`                                                                                                                                                                                                                                  |
| `vendor_sessions`              | `account_id`, `vendor_id`, `token_hash`, `device_label`, `step_up_at`, `last_seen_at`, `expires_at`, `revoked_at`                                                                                                                                                                                           |
| `vendors`                      | `currency` (char(3), ISO 4217, default `USD`), `locale` (default `en-US`), `contact_phone_e164` (optional), `settings` (jsonb: delivery zones and pickup, hours, policies, agent, branding, alerts)                                                                                                         |
| `stripe_accounts`              | `vendor_id` (unique), `stripe_account_id` (unique), `charges_enabled`, `payouts_enabled`, `details_submitted`, `requirements_due` (text[]), timestamps                                                                                                                                                      |
| `products`, `product_variants` | `price_amount` and `price_override` in minor units; `price_currency` char(3)                                                                                                                                                                                                                                |
| `orders`                       | `currency`, `subtotal_amount`, `delivery_fee_amount`, `discount_amount`, `total_amount`, `customer_email`, `status`, `attention`, `public_token`, `expires_at`, `paid_at`, `fulfilled_at`, `cancelled_at`                                                                                                   |
| `payments`                     | `order_id`, `vendor_id`, `provider` (`stripe` or `fake`), `provider_session_id`, `provider_payment_intent_id`, `checkout_url`, `amount`, `currency`, `application_fee_amount`, `status` (`pending`, `paid`, `expired`, `cancelled`), `expires_at`, `paid_at`; unique on (`provider`, `provider_session_id`) |
| `plans`                        | `monthly_price` (minor units), `currency`, `period_prices` (months to price), `limits` (jsonb), `active`, `sort`                                                                                                                                                                                            |
| `subscriptions`                | `vendor_id` (unique), `plan_id`, `status`, `trial_ends_at`, `current_period_start`, `current_period_end`, `grace_ends_at`, `stripe_subscription_id` (unique), `billing_months` (1, 3 or 12), `cancel_at_period_end`                                                                                         |
| `billing_customers`            | `vendor_id` (unique), `provider`, `stripe_customer_id` (unique): the vendor's Stripe Customer on the platform account                                                                                                                                                                                       |
| `subscription_invoices`        | `vendor_id`, `subscription_id`, `stripe_invoice_id` (unique), `plan_id`, `months`, `status` (`paid` or `failed`), `subtotal` (plan price, before discounts and tax), `amount` (charged), `currency`, `hosted_invoice_url`, `invoice_pdf`, `period_start`, `period_end`, `paid_at`                           |
| `stripe_events`                | `id` (the Stripe event id), `type`, `received_at`                                                                                                                                                                                                                                                           |

Currency columns are plain `char(3)` with a check `~ '^[A-Z]{3}$'`. Migrations are one fresh history: extensions, generated schema, plan seed. There is no data migration from v0.3; deploy on a new database.

### 4.4 State machines

**Order**

```
                  order created, stock reserved
                              │
                              ▼
   ┌────────────── pending_payment ──────────────┐
   │                │   │                        │
   │ session paid   │   │ session and reservation│ customer or vendor
   ▼                │   │ expired                │ cancels
  paid ◀────────────┘   ▼                        ▼
   │  │               expired ──new session──▶ pending_payment (stock reserved again)
   │  └ vendor cancels (refund arranged in Stripe) ─▶ cancelled
   ▼
 fulfilled
```

A Checkout Session that was already shown to a customer can still be paid after the order moved on. Late payments are always recorded:

- For an expired or cancelled order, the order becomes `paid` if the stock can be reserved again. Otherwise it gets `attention = 'paid_without_stock'` and the vendor is alerted to refund the customer from the Stripe dashboard.
- For an order that is already paid, the second payment is recorded, the order gets `attention = 'paid_twice'`, and the vendor is alerted to refund it.
- When a session is replaced, the old payment is marked `cancelled` and the session is ended at Stripe, which keeps double payments rare.

**Payment** (orders and subscriptions)

```
 pending ──paid (webhook or lookup)──▶ paid
    │
    ├──session expired, nothing paid──▶ expired ──late paid (recorded)──▶ paid
    └──order cancelled or session replaced──▶ cancelled ──late paid (recorded)──▶ paid
```

For a plan subscription there is no pending payment: every period is a Stripe invoice (§3.7).

**Subscription**

```
 (none) ──start trial──▶ trialing
 (none) or trialing ──Stripe subscription started (invoice.paid)──▶ active
 trialing ──trial ends unpaid──▶ suspended        (no grace for an unpaid trial)
 active ──invoice.paid for the next period──▶ active (period extended)
 active ──invoice.payment_failed──▶ grace ──7 days──▶ suspended   (Stripe keeps retrying)
 grace ──invoice.paid──▶ active
 active ──cancel at period end (portal)──▶ active with cancel_at_period_end ──subscription.deleted──▶ suspended
 grace or active ──subscription.deleted, unpaid or paused at Stripe──▶ suspended
 suspended ──new Stripe subscription──▶ active
```

Status changes come from the Stripe events, from the reconciler, and from one scheduled job (every 5 minutes) that persists what the dates imply (grace, suspension). All are conditional or idempotent writes (§7.6).

**Conversation mode**

```
 bot ──vendor writes in the thread, or the handoff tool──▶ human
 human ──30 minutes without a vendor message, or the vendor resumes──▶ bot
 bot ──vendor pauses the bot for one chat or all chats──▶ paused ──vendor resumes──▶ bot
```

When a conversation returns to `bot` and the customer's last message is unanswered, the bot answers it.

**Product draft:** `processing` → `needs_review` → `confirmed` or `discarded`; `processing` → `failed`.

**Password reset token:** `issued` → `used` (once), or expired after 1 hour. A used or expired token is never accepted again.

**Payout status:** `not_started` → `pending` → `active`; `active` or `pending` → `restricted` when Stripe disables charges or payouts; `restricted` → `active` when the vendor supplies what Stripe asks for.

### 4.5 Money rules

- Every amount is an integer in the minor units of its currency (cents for USD and EUR, whole units for JPY). Floating point is never used for money. `@selly/money` exports `currencyExponent`, `isSupportedCurrency`, `toMinor` (decimal string to minor units), `formatMoney`, `applyBps` (basis points, half up) and `sumMoney`.
- The supported set is the Stripe-supported currencies with zero or two decimals. Three-decimal currencies are excluded (F6).
- A shop prices in one currency (`vendors.currency`, default USD). A cart is in that currency. A product's price is `{amount, currency}` and must match the shop's.
- The order total is `subtotal + delivery_fee − discount`, computed by core. The chat or the page sends `expected_total`; a different total answers `PRICE_CHANGED` (409) with the new one.
- Delivery fees come from the vendor's zones, added by core. Discounts come only from the cart quote within the vendor's negotiation limit (§8.4).
- The platform fee is `applyBps(total, PLATFORM_FEE_BPS)`. Plan prices are in the platform currency, `PLATFORM_CURRENCY`.
- Example: an order of `{amount: 16000, currency: "USD"}` is $160.00. With `PLATFORM_FEE_BPS=250` the platform keeps 400 (`$4.00`) and Stripe transfers the rest to the vendor, after Stripe's own processing fees, which the platform account pays on destination charges.

### 4.6 Inventory rules

- `available = on_hand − reserved`. Every change goes through the `inventory` module and writes an `inventory_movements` row in the same transaction.
- **Reserve** (order creation), one statement per line, in variant id order to avoid deadlocks: `update core.product_variants set reserved = reserved + $q where id = $id and on_hand - reserved >= $q`. Zero rows updated means out of stock, and the transaction rolls back.
- **Commit** (order paid): `on_hand -= q`, `reserved -= q`, movement `sale`.
- **Release** (expired or cancelled): `reserved -= q`, movement `release`.
- **Restock or adjust** (vendor): `on_hand += delta`. Stock can never go below `reserved`.
- A reservation lasts until the order expires: the Checkout Session's expiry plus 2 minutes of grace, extended when a new session is created for the same order.
- **Abuse limits:** at most 3 pending orders per customer identity per vendor, at most 5 units of one variant per pending order, and web orders need a phone number.

---

## 5. API contract

This section is the contract between web, agent and core. The machine-readable version is [`api.json`](api.json): OpenAPI 3.1 with every request body, every response and every error in full, plus examples. Core's tests validate real responses against it (`assertContract` in `apps/core/src/contract.ts`), so the file and the code cannot drift silently.

### 5.1 Conventions

- **Paths.** `/api/v1/...` for the public and vendor API. `/internal/v1/...` for service-to-service calls, reachable only on the private network.
- **JSON** with snake_case keys.
- **Identifiers.** UUIDv7 strings. Customers see `order.number` and `order.public_token` in links. Raw ids never appear in customer URLs.
- **Time.** RFC 3339 in UTC.
- **Money.** `{ "amount": 15000, "currency": "USD" }`: integer minor units plus an ISO 4217 code.
- **Errors.** RFC 9457 `application/problem+json`, with a stable `code` (catalog in §7.4), a `trace_id`, and `errors[]` for field or line errors.
- **Idempotency.** `Idempotency-Key` (16 to 64 characters) is required on `POST /orders`, `POST /vendors/me/subscription/checkout`, `POST /inventory` and `POST /inventory/restock-ai`, and on their internal twins. A replay within 24 hours returns the stored response. The same key with a different body returns 422 `IDEMPOTENCY_MISMATCH`. Chat messages use the body field `client_message_id`. `POST /checkout/{token}/session` is idempotent by itself: it returns the live session.
- **Pagination.** `?limit=` (at most 100) and `?cursor=`. Responses look like `{ "data": [...], "next_cursor": "..." }`.
- **Caching.** Public store reads send `Cache-Control: public, max-age=30, stale-while-revalidate=300`.
- **Rate limits.** 429 with `Retry-After`. Per IP on the public API, per vendor on the vendor API, per chat token on the chat API, per service token on the internal API.
- **Authentication.**

| Caller                            | Mechanism                                                                                                                                                  |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer, storefront and checkout | None. Checkout endpoints are addressed by `public_token`.                                                                                                  |
| Customer, chat                    | `Authorization: Bearer <chat session token>`, issued by `POST /chat/sessions`.                                                                             |
| Vendor                            | Session cookie `selly_session`, with an Origin check on every state-changing request. Sensitive actions need a step-up (the password, valid 10 minutes).   |
| Stripe to core                    | `Stripe-Signature` header on `POST /webhooks/stripe`, verified against the raw body.                                                                       |
| Agent to core                     | `Authorization: Bearer <service token>` with scopes. Also `X-Request-Id`, and `X-Actor` (`customer:<conversation id>` or `vendor:<id>`) for the audit log. |
| Core to agent                     | HMAC-SHA256 over the timestamp and body: `X-Selly-Signature: t=<unix>,v1=<hex>`, 5-minute tolerance.                                                       |

### 5.2 Endpoint catalog

The full list, with schemas and examples, is in [`api.json`](api.json). The groups below name the routes that carry the Stripe and account design.

| Group                          | Routes                                                                                                                                                                                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Auth                           | `POST /api/v1/auth/signup`, `login`, `logout`, `step-up`; `GET /api/v1/auth/me`; `POST /api/v1/auth/password/forgot`, `reset`, `change`; `GET /api/v1/auth/sessions`; `DELETE /api/v1/auth/sessions/{id}`                                                          |
| Storefront                     | `GET /api/v1/stores/{slug}`, `.../products`, `.../products/{product_id}`; `POST /api/v1/stores/{slug}/cart-quotes`                                                                                                                                                 |
| Orders and checkout            | `POST /api/v1/orders`; `GET /api/v1/checkout/{token}`, `.../status`, `.../events` (SSE); `POST /api/v1/checkout/{token}/session`                                                                                                                                   |
| Webhooks                       | `POST /api/v1/webhooks/stripe`                                                                                                                                                                                                                                     |
| Payouts (Connect)              | `GET /api/v1/vendors/me/payouts`; `POST .../payouts/onboarding`, `.../payouts/dashboard-link`                                                                                                                                                                      |
| Vendor                         | `POST /api/v1/vendors`; `GET` and `PATCH /api/v1/vendors/me`; alert email: `POST` and `DELETE /api/v1/vendors/me/alerts/email`, `POST .../alerts/email/verify`; `GET /api/v1/vendors/dashboard/metrics`; `GET /api/v1/vendors/me/events` (SSE); push subscriptions |
| Plans and subscription         | `GET /api/v1/plans`; `GET /api/v1/vendors/me/subscription`; `POST .../subscription/trial`, `.../subscription/checkout`; `GET .../subscription/payments`, `.../subscription/payments/{id}`                                                                          |
| Vendor orders                  | `GET /api/v1/orders`, `/orders/{id}`; `PATCH /api/v1/orders/{id}/fulfill`; `POST /api/v1/orders/{id}/cancel`                                                                                                                                                       |
| Catalog and stock              | `/api/v1/inventory...`, `/api/v1/vendors/me/categories...`, drafts, `POST /api/v1/media/uploads`                                                                                                                                                                   |
| Chat, inbox, assistant (agent) | `/api/v1/chat/...`, `/api/v1/conversations...`, `/api/v1/assistant/messages`                                                                                                                                                                                       |
| Internal (agent to core)       | `/internal/v1/...`, each with its own documented scope; `POST /internal/v1/sessions/introspect`                                                                                                                                                                    |
| Development only               | `GET /api/v1/dev/fake-checkout/{session}`, `POST .../pay` (`PAYMENT_PROVIDER=fake`, never in production)                                                                                                                                                           |

### 5.3 Behaviour notes

- **Orders.** `POST /orders` prices the cart again, checks `expected_total`, reserves stock and records the order in one transaction. It returns `{order, checkout_url}`. No Stripe call happens yet: the customer opens `checkout_url` and the page creates the session.
- **Order and checkout views.** Orders show `total: {amount, currency}`. The checkout view adds `payment: {payment_id, status, checkout_url, expires_at}`, where `checkout_url` is present only while the session can still be paid.
- **Cancelling.** An unpaid order releases stock and ends its open sessions. A paid order is cancelled without touching stock, and the vendor refunds from the Stripe dashboard. A fulfilled order cannot be cancelled.
- **Vendor money.** Dashboard revenue is the vendor's currency in minor units. The series chart uses the same unit.
- **Events.** The vendor stream carries `order.*`, `payouts.updated`, `subscription.updated`, `usage.warning`, `draft.ready` and the conversation events. The agent receives `order.*`, `draft.requested`, `stock.low` and `entitlements.changed`.

### 5.4 Contract source of truth

- Today, [`api.json`](api.json) is written by hand. Core's tests validate its examples' shapes against the responses it actually sends, and `internal-scopes.test.ts` checks that every internal route has exactly the scope the file documents.
- Next, Zod schemas in `packages/contracts` define every request, response, error code and event, and the OpenAPI file is generated from them.
- Web and agent use typed clients built from the same schemas.

---

## 6. Key flows

### 6.1 A customer asks in the chat on the vendor's website

```
 Customer      Chat widget (web)        agent                 LLM            core
    │ opens the chat │                    │                    │               │
    │───────────────▶│ POST /chat/sessions (store_slug)        │               │
    │                │───────────────────▶│ GET /internal/v1/stores/{slug}/vendor
    │                │                    │───────────────────────────────────▶│
    │                │                    │◀── vendor, chat enabled ───────────│
    │                │◀── token, greeting and disclosure       │               │
    │                │ GET /chat/events (SSE)                  │               │
    │ "Black dress   │ POST /chat/messages (client_message_id) │               │
    │  in 42?"       │───────────────────▶│ 202                │               │
    │                │                    │ GET entitlements (cached 60 s)     │
    │                │                    │ waits 1.5 s for more messages      │
    │                │                    │ GET agent-profile (cached 60 s)    │
    │                │                    │ system prompt, history, tools ────▶│
    │                │                    │◀── tool call search_products       │
    │                │                    │ GET /internal/v1/vendors/{id}/products/search
    │                │                    │───────────────────────────────────▶│
    │                │                    │◀── 2 available ────────────────────│
    │                │                    │ tool result ─────▶ LLM: reply text and quick replies
    │                │                    │ POST usage (one agent turn) ──────▶│
    │◀── SSE message: text, product card, quick replies        │               │
```

### 6.2 Checkout from the chat, paid on Stripe

```
 Customer    Chat widget     agent        core                 Stripe            Vendor dashboard
    │ "Order it", │             │            │                    │                    │
    │ name, phone │             │            │                    │                    │
    │────────────▶│ POST /chat/messages      │                    │                    │
    │             │────────────▶│ POST /internal/v1/vendors/{id}/cart-quotes           │
    │             │             │───────────▶│ total 160.00 USD with delivery           │
    │             │◀── "Total $160.00 delivery included. Create the order?"             │
    │ "Yes"       │             │ POST .../orders (Idempotency-Key, expected_total)     │
    │             │             │───────────▶│ one transaction: reserve stock, insert order,
    │             │             │            │ write outbox order.created               │
    │             │             │◀── order A7K2, checkout_url                           │
    │             │◀── order card "Order A7K2" with a Pay button                        │
    │ opens /c/{token}          │            │                    │                    │
    │───────────────────────────────────────▶ GET /checkout/{token}                     │
    │ clicks "Pay securely with Stripe"      │                    │                    │
    │───────────────────────────────────────▶ POST /checkout/{token}/session            │
    │                                        │ vendor account can take charges?         │
    │                                        │ fee = applyBps(total, PLATFORM_FEE_BPS)  │
    │                                        │ checkout.sessions.create ────────────────▶│
    │                                        │◀── session id, url, expires_at           │
    │                                        │ insert payments row, extend reservation  │
    │◀── 201 {checkout_url, expires_at, payment_id}                                     │
    │ browser goes to Stripe Checkout, enters the card ────────────────────────────────▶│
    │                                        │◀── webhook checkout.session.completed    │
    │                                        │ verify signature, record event id        │
    │                                        │ settle: payment paid, order paid, commit stock,
    │                                        │ outbox order.paid (one transaction)      │
    │◀── redirect to /c/{token}?paid=1, SSE status paid                                 │
    │             │             │◀── signed event order.paid         │         dashboard SSE + Web Push
    │             │◀── system message "Payment received. Order A7K2 confirmed."         │
```

If the webhook does not arrive, the reconciler's `retrieve` call finds the paid session within `RECONCILE_INTERVAL_MS` and runs the same settlement.

### 6.3 A vendor subscribes (and Stripe renews)

```
 Vendor (dashboard)          core                          Stripe
    │ picks plan pro, 3 months │                              │
    │ POST /vendors/me/subscription/checkout (Idempotency-Key) │
    │─────────────────────────▶│ customers.create (once, metadata.vendor_id) ▶│
    │                          │ checkout.sessions.create mode=subscription,  │
    │                          │ price_data 82.65 every 3 months ────────────▶│
    │◀── {checkout_url}        │◀── session url               │
    │ browser goes to Stripe Checkout, pays ─────────────────▶│
    │                          │◀── checkout.session.completed (subscription id)
    │                          │ subscriptions.retrieve, check price vs plans
    │                          │◀── invoice.paid (hosted_invoice_url, invoice_pdf)
    │                          │ one transaction: invoice row, period from the invoice line,
    │                          │ status active, notify subscription.updated, outbox entitlements.changed
    │◀── back at /app/billing?paid=1, SSE subscription.updated
    │ ... every 3 months Stripe charges the card and sends invoice.paid again ...
    │ POST /vendors/me/subscription/portal (step-up) ─────────▶│ billingPortal.sessions.create
    │◀── {url}: card, cancel at period end, invoices
```

### 6.4 Vendor onboarding

```
 Vendor (phone)         Dashboard PWA                 core                       Stripe
    │ email + password       │ POST /auth/signup        │                            │
    │───────────────────────▶│─────────────────────────▶│ create account, session    │
    │                        │◀── cookie, vendor: null  │                            │
    │ shop name, currency,   │ POST /vendors            │                            │
    │ contact phone          │─────────────────────────▶│ create shop                │
    │                        │ POST /vendors/me/subscription/trial (Pro, 14 days)    │
    │ first product (photo or form)                     │                            │
    │ "Set up payouts"       │ POST /auth/step-up (password)                         │
    │                        │ POST /vendors/me/payouts/onboarding {country?}        │
    │                        │─────────────────────────▶│ accounts.create (Express) ▶│
    │                        │                          │ accountLinks.create ──────▶│
    │                        │◀── {url}                 │                            │
    │ identity and bank details on Stripe ─────────────────────────────────────────▶│
    │                        │                          │◀── account.updated         │
    │                        │◀── SSE payouts.updated, status active                 │
    │ shop is live and takes orders                                                    │
```

Payouts can be skipped during onboarding. The shop is then published and answers questions, but shows that it does not take orders yet.

### 6.5 Restock from a photo, in the dashboard assistant

1. The vendor sends photos and text ("Add these sneakers at 200, 5 pairs, sizes 40 to 44") to the assistant.
2. The agent calls `POST /internal/v1/vendors/{id}/product-drafts`. Core checks the plan's draft quota, stores the draft as `processing` and writes `draft.requested` with one-hour private image links.
3. The extraction model returns a structured draft with a confidence per field. Ambiguities become questions with buttons ("5 in total, or 5 per size?").
4. The vendor confirms (new product, or restock of a matching one). Only then does core write to the catalog (ADR-12).

### 6.6 The vendor takes over a chat

The vendor opens the conversation in the dashboard inbox and writes a reply. The conversation mode becomes `human`, the bot stays silent, and the customer sees the vendor's name. After 30 minutes without a vendor message, or on "resume bot", the mode returns to `bot`, and the bot answers any unanswered customer message.

### 6.7 Expiry and late settlement

```
 Reconciler (job leader)            core                          Stripe          agent
    │ pending payments past expires_at   │                           │               │
    │───────────────────────────────────▶│ lookupCheckout ──────────▶│               │
    │                                    │◀── paid?                  │               │
    │  paid:    normal settlement of 6.2                                              │
    │  not paid: one transaction expires the payment and the order, releases the stock,
    │            writes outbox order.expired ─────────────────────────────────────────▶│
    │                                                          the agent can offer a new link
```

A payment that arrives later for an expired or cancelled order is recorded. The order becomes `paid` if the stock can be reserved again; otherwise the vendor is asked to refund (§4.4). A payment on a session core did not create logs a warning and changes nothing.

### 6.8 Password reset

```
 Vendor                    Web                       core                    Email
    │ "Forgot password"      │ POST /auth/password/forgot {email}              │
    │───────────────────────▶│─────────────────────────▶│ 202 always           │
    │                        │                          │ (account exists) token, hashed, 1 h
    │                        │                          │ send link ──────────▶│
    │ opens the link         │ /reset-password?token=...│                      │
    │ new password           │ POST /auth/password/reset {token, password}      │
    │───────────────────────▶│─────────────────────────▶│ set hash, revoke all sessions, 204
    │ signs in again         │                          │                      │
```

---

## 7. Inter-service communication and reliability

### 7.1 How components talk

| From → to      | Mechanism                                                             | Delivery                                   | Authentication                                               | Timeouts and retries                                                                                                            |
| -------------- | --------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| web → core     | HTTPS REST, JSON. SSE for live updates                                | request and response                       | vendor cookie, or the checkout token in the path             | 10 s. Retry GET once. POST only with an `Idempotency-Key`.                                                                      |
| web → agent    | HTTPS REST and SSE (chat, inbox, assistant)                           | request and response; stream               | chat bearer token, or the vendor cookie checked through core | POST answers 202 at once. Assistant POST 20 s (includes the LLM). Streams resume with `Last-Event-ID`.                          |
| agent → core   | REST on the private network, typed client                             | request and response                       | service token with scopes, `X-Request-Id`, `X-Actor`         | reads 3 s, writes 8 s, order creation 15 s. One retry on network errors, with the same `Idempotency-Key`.                       |
| core → agent   | signed HTTP POST to `/internal/v1/events`, from the outbox dispatcher | at least once, in order per key (order id) | HMAC-SHA256                                                  | backoff 1 s, 5 s, 30 s, 2 min, 10 min, 1 h, then dead letter and an alert. The agent ignores an `event_id` it has already seen. |
| core → Stripe  | HTTPS through the official SDK                                        | request and response                       | secret key                                                   | 15 s timeout, 2 automatic retries, idempotency keys on creates                                                                  |
| Stripe → core  | signed webhook                                                        | at least once, possibly out of order       | `Stripe-Signature`                                           | Stripe retries for days; core answers 200 for duplicates                                                                        |
| core → browser | SSE and Web Push                                                      | at most once, with resume                  | session cookie, or the push subscription                     | the client reloads state on reconnect                                                                                           |
| inside core    | LISTEN/NOTIFY for SSE fan-out; the job leader runs background work    | at least once                              | none                                                         | per job                                                                                                                         |

### 7.2 Chat message ingestion

1. Check the bearer token (hash lookup), the rate limit and the message size. Answer 401 `CHAT_SESSION_EXPIRED` for an unknown or expired token.
2. Insert the message with its `client_message_id` (`on conflict do nothing`). A repeat returns the stored message.
3. Answer 202 immediately.
4. A job processes the conversation: one turn at a time per conversation, messages that arrived within 1.5 seconds merged into one turn, then the mode check (in `human` or `paused` the message is only stored and the vendor is alerted), then the agent (§8.2).
5. The reply is stored and published on the conversation's SSE stream. A failed turn publishes the fixed handoff reply (§7.5).

### 7.3 Payment confirmation path

`Stripe → webhook route → handleStripeEvent → settleSession → settlePayment` for orders, and `→ handleCheckoutCompleted | handleInvoicePaid | handleInvoiceFailed | handleSubscriptionEvent` for plan subscriptions:

- An order settlement is matched by `(provider, provider_session_id)`, never by amount alone. When Stripe reports an amount and currency, they must equal the stored ones, or nothing settles.
- Order payment, one transaction: conditional update of `payments` from its current status to `paid`; the order to `paid` (or the `attention` flag of §4.4); stock commit; audit record; outbox `order.paid`.
- Plan subscription: `invoice.paid` writes one `subscription_invoices` row per Stripe invoice (a failed one that is paid later becomes `paid`) and extends the period from the invoice line in the same transaction; `invoice.payment_failed` writes a `failed` row and moves the subscription to `grace`; `customer.subscription.updated` and `.deleted` mirror the plan, `cancel_at_period_end` and the status. Each writes an audit record, a `subscription.updated` notification for the dashboard and an outbox `entitlements.changed` for the agent. The price of the invoice (`subtotal`) or of the subscription item is compared to the `plans` row before anything is trusted; a mismatch is refused and audited (`subscription.billing_mismatch`).
- After the commit: `NOTIFY` wakes SSE subscribers (order page, dashboard). The outbox dispatcher sends `order.paid` to the agent, which adds a system message to the customer's chat. Core sends a Web Push to the dashboard.
- Idempotent twice over: a duplicate event id is dropped by `stripe_events`, and a repeated settlement finds the payment or invoice already recorded. Plan events may arrive in any order: each one is complete on its own (the vendor comes from our rows, the customer, or the metadata Selly put on the subscription).

Reconciliation, because webhooks can be missed (F4): the reconciler looks up every pending order payment every `RECONCILE_INTERVAL_MS`, expires the ones Stripe reports expired, and expires orders past their deadline whose payments are not paid. The late-payment check covers the last 24 hours. For plan subscriptions it calls `subscriptions.retrieve` for each subscription whose paid period ended in the last day and that nothing has written to for 30 minutes, and mirrors the result like the events do.

### 7.4 Error codes

Every error is `application/problem+json` with a stable `code`. The catalog lives in `packages/contracts/src/errors.ts`.

| Code                        | Status   | Retry              | Web                                                                         | Agent                                                  |
| --------------------------- | -------- | ------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------ |
| `OUT_OF_STOCK`              | 409      | no                 | shows what is left                                                          | suggests other sizes or colours                        |
| `PRICE_CHANGED`             | 409      | no                 | shows the new total and asks to confirm                                     | gives the new total and asks to confirm                |
| `PAYMENT_UNAVAILABLE`       | 503      | yes, `Retry-After` | "Payment is temporarily unavailable" and the vendor's phone if there is one | apologises, hands off to the vendor, alerts the vendor |
| `CHECKOUT_EXPIRED`          | 410      | no                 | button "New payment link"                                                   | offers a new link                                      |
| `TOO_MANY_PENDING_ORDERS`   | 429      | no                 | explains the limit                                                          | explains the limit                                     |
| `VALIDATION_FAILED`         | 422      | no                 | field errors                                                                | asks for the missing information                       |
| `UNAUTHORIZED`              | 401      | no                 | sign-in                                                                     | not applicable                                         |
| `INVALID_CREDENTIALS`       | 401      | no                 | "The email or the password is not correct."                                 | not applicable                                         |
| `EMAIL_TAKEN`               | 409      | no                 | offers to sign in                                                           | not applicable                                         |
| `RESET_TOKEN_INVALID`       | 410      | no                 | "This link is no longer valid." and a form to ask for a new one             | not applicable                                         |
| `RATE_LIMITED`              | 429      | yes, `Retry-After` | "Too many requests, try again in a moment."                                 | waits, then hands off                                  |
| `STEP_UP_REQUIRED`          | 403      | no                 | asks for the password                                                       | not applicable                                         |
| `CHAT_SESSION_EXPIRED`      | 401      | no                 | the widget opens a new session                                              | not applicable                                         |
| `STORE_PAUSED`              | 403      | no                 | "This shop is temporarily closed"                                           | not applicable                                         |
| `ORDERS_NOT_OPEN`           | 403      | no                 | the cart says the shop does not take orders yet                             | answers questions, hands over to the vendor            |
| `CHAT_UNAVAILABLE`          | 403      | no                 | hides the chat                                                              | not applicable                                         |
| `PLAN_LIMIT_REACHED`        | 409      | no                 | shows the limit and the upgrade button                                      | not applicable                                         |
| `FEATURE_NOT_IN_PLAN`       | 403      | no                 | shows what the next plan adds                                               | asks the customer to write the message (voice notes)   |
| `DOWNGRADE_NOT_ALLOWED_YET` | 409      | no                 | no longer returned: plan changes are made in the Stripe Customer Portal     | not applicable                                         |
| `ALREADY_SUBSCRIBED`        | 409      | no                 | sends the vendor to "Manage billing" (the Stripe Customer Portal)           | not applicable                                         |
| `TRIAL_ALREADY_USED`        | 409      | no                 | says the trial was used by this account, offers the plans                   | not applicable                                         |
| `AGENT_QUOTA_EXCEEDED`      | 429      | no                 | not shown to customers                                                      | fixed reply and handoff; the vendor is alerted         |
| `PROVIDER_TIMEOUT`          | 504      | yes                | retries once                                                                | retries once, then hands off                           |
| `IDEMPOTENCY_MISMATCH`      | 422      | no                 | bug report                                                                  | bug report                                             |
| `REQUEST_IN_PROGRESS`       | 409      | yes                | retries                                                                     | retries                                                |
| `NOT_FOUND`, `FORBIDDEN`    | 404, 403 | no                 | error page                                                                  | not applicable                                         |
| `INTERNAL`                  | 500      | yes                | error page                                                                  | hands off                                              |

### 7.5 When a dependency fails

| Dependency                    | Failure                            | Detection                                             | Fallback                                                                                                                                            | What the user sees                                                   |
| ----------------------------- | ---------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Stripe API (session creation) | timeout, 5xx, rate limit           | SDK errors after two retries                          | the order stays `pending_payment` and its reservation holds; the caller gets `PAYMENT_UNAVAILABLE` with `Retry-After` and can try again             | "Payment is temporarily unavailable. Try again in a minute."         |
| Stripe webhooks               | late, lost or duplicated           | none for a lost one                                   | the reconciler polls pending order sessions and re-reads plan subscriptions that ended a period in the last day; duplicates are dropped by event id | a few seconds' delay                                                 |
| Vendor's Stripe account       | charges disabled, requirements due | `account.updated`, and a re-check at session creation | orders are refused with `PAYMENT_UNAVAILABLE`; the vendor is told on the dashboard (`payouts.updated`)                                              | the shop shows it cannot take orders yet                             |
| Stripe (subscription session) | same as above                      | same                                                  | the vendor retries; the grace period covers short outages                                                                                           | "The payment page could not be created. Try again in a few minutes." |
| LLM provider                  | 5xx, timeout, rate limit           | 12-second deadline per turn                           | one retry on the backup model or provider; then a fixed reply with a handoff                                                                        | "I'm passing your message to the vendor, who will answer shortly."   |
| Product extraction            | low confidence, failure            | schema validation, confidence below 0.6               | ask the vendor for the missing fields in text                                                                                                       | not applicable                                                       |
| Speech to text                | low confidence, unknown language   | confidence score                                      | ask for a written message, or hand off                                                                                                              | "I did not catch the voice note. Could you write it?"                |
| Agent (chat)                  | down                               | health checks                                         | the storefront and checkout keep working. The widget shows "Chat unavailable"                                                                       | the chat is unavailable, the shop is not                             |
| Core entitlements             | unreachable                        | timeout                                               | the agent uses its last cached entitlements for up to 10 minutes, then the fixed reply and handoff                                                  | same as above                                                        |
| Email provider                | send fails                         | provider error                                        | the reset email is retried by asking again (one-minute cooldown); alert codes can be requested again                                                | "If the address has an account, we sent a link."                     |
| PostgreSQL                    | down                               | health checks                                         | the API answers 503                                                                                                                                 | an error page                                                        |
| Object storage or CDN         | down                               | health checks                                         | pages render without images (alt text)                                                                                                              | text-only pages                                                      |

### 7.6 Consistency rules

- Commerce data lives in core only. The agent never keeps prices or stock beyond one turn.
- Paid means Stripe said so: a verified webhook event, or core's own `retrieve` of the Checkout Session (ADR-06).
- Every state change is a conditional update (`where status = <expected>`), so two workers can never apply the same change twice.
- Messages and notifications leave through the outbox after the commit, never from inside a transaction.
- Stripe calls that create things carry idempotency keys derived from our own ids, so a retry cannot create a second session or account.
- A periodic check compares paid payments, paid orders, stock movements and subscription periods, and reports any mismatch.

---

## 8. AI agent

### 8.1 Two roles, one engine

| Role             | Where                                                              | Who                  | Tools                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sales agent      | the chat on the vendor's storefront (`web` channel)                | customers            | catalog search, product detail, cart quote, order creation, order status, shop information, handoff                                                  |
| Vendor assistant | the assistant chat in the dashboard (`web` channel, role `vendor`) | the signed-in vendor | product drafts from photo, text or voice; confirm drafts; adjust stock; change prices; list orders; mark fulfilled; metrics; pause or resume the bot |

Routing: the chat session token gives the conversation, and the conversation gives the vendor (fixed when the session was opened from the store slug). The assistant is reached with the vendor's session cookie, which core confirms through `POST /internal/v1/sessions/introspect`. The engine does not know the channel: it receives normalised messages and returns an `AgentReply` that a `ChannelAdapter` renders (§3.9).

### 8.2 One turn

1. The conversation job takes the turn (one at a time) and waits 1.5 seconds for more messages from the same person.
2. Entitlements: core's answer says whether the shop is live, the chat is on and agent replies remain this month. Otherwise the turn ends with the fixed reply and a handoff (§3.7).
3. Pre-processing: a voice note goes to speech to text with a confidence score (Pro and Business). A product the customer was viewing becomes context. Quick-reply taps map to intents.
4. Mode check: in `human` or `paused` mode, the message is only stored.
5. Context, about 6,000 to 8,000 tokens: the system prompt (role, scope, safety rules, style), the shop profile from core (cached 60 seconds, including the shop currency), the conversation summary and the last 8 messages, the conversation state, and the tool definitions for this role only.
6. LLM call with tools: at most 4 tool rounds and a 12-second deadline for the whole turn.
7. Tools call core through the typed client. Tool results are data. Errors are handled by code (§7.4).
8. Rendering for the web: one message per turn, text with optional product, cart or order cards and at most 4 quick replies. Links go to our own domain only.
9. Store the reply, publish it on the SSE stream, report one usage unit to core, and refresh the summary about every 6 turns with a cheap model call.

### 8.3 Tools

The vendor id is never a tool parameter. It comes from the routing in §8.1. Money in tool inputs and outputs is `{amount, currency}` in minor units.

```ts
// Sales agent (customer conversations)
search_products(p: { query: string; size?: string; color?: string; max_price?: number; limit?: number }): {
  results: { product_id: string; title: string; price: Money; image_url: string; url: string;
             variants: { variant_id: string; options: Record<string, string>; available: number }[] }[];
};
get_product(p: { product_id: string }): ProductDetail;
quote_cart(p: { items: { variant_id: string; quantity: number }[];
                delivery: { method: 'delivery' | 'pickup'; zone_id?: string };
                discount_pct?: number }): { subtotal: Money; delivery_fee: Money; discount: Money; total: Money; max_discount_pct: number };
create_order(p: { items: { variant_id: string; quantity: number }[];
                  customer: { display_name: string; phone_e164: string; email?: string };
                  delivery: { method: 'delivery' | 'pickup'; zone_id?: string; address_text?: string; note?: string };
                  expected_total: Money }): { number: string; checkout_url: string; total: Money; expires_at: string };
get_order_status(p: { number: string }): { status: OrderStatus; paid_at?: string; fulfilled_at?: string };
get_shop_info(p: { topic: 'delivery' | 'hours' | 'location' | 'returns' | 'payment' }): ShopInfo;
handoff_to_vendor(p: { reason: 'customer_request' | 'negotiation' | 'complaint' | 'unsure' | 'other'; summary: string }): { ok: true };

// Vendor assistant (vendor conversations only)
create_product_draft(p: { image_keys: string[]; text?: string }): Draft;
answer_draft_question(p: { draft_id: string; question_id: string; answer: string }): Draft;
confirm_product_draft(p: { draft_id: string; mode: 'new' | 'restock'; target_product_id?: string }): Product;
adjust_stock(p: { product_ref: string; options?: Record<string, string>; set_to?: number; delta?: number; reason: 'restock' | 'adjustment' }): Variant;
update_price(p: { product_ref: string; price: Money }): Product;
list_orders(p: { status?: OrderStatus; period?: 'today' | '7d' }): OrderSummary[];
mark_fulfilled(p: { number: string }): OrderSummary;
get_metrics(p: { period: 'today' | '7d' | '30d' }): Metrics;
set_bot_mode(p: { scope: 'all' | 'conversation'; mode: 'bot' | 'paused'; minutes?: number }): { ok: true };
```

### 8.4 Guardrails

- **Scope.** The agent only handles this vendor's products, orders and shop information. Anything else gets a short, polite refusal and an offer to help with the shop.
- **Facts come from tools.** Prices, stock, delivery fees and totals come from core. The model never computes a total. `create_order` requires `expected_total` equal to the last quote.
- **No change without consent.** An order is created only after the customer says yes. Drafts need the vendor's confirmation. A price change over 30 % or stock set to 0 is applied with an "Undo" button that reverts it within 5 minutes.
- **Prompt injection.** Customer text, transcripts and shop descriptions are untrusted data. Tools are scoped by server-side context. A customer conversation never gets vendor tools, because the tool list is chosen by role before the model is called.
- **Output filter.** Links only to our own domain and the vendor's contact. No phone numbers except the vendor's. A maximum length per message. Order cards accept only a checkout URL on our own domain.
- **Negotiation.** The vendor sets `negotiation.mode` (`fixed` or `allow`) and `max_discount_pct`. Core enforces the limit in the cart quote, whatever the model asks for.
- **Handoff triggers.** The customer asks for a person, a negotiation goes past the limit, a complaint, two failed attempts to understand, a low-confidence voice note, a problem with an order, the plan's reply quota is used up.
- **Disclosure.** The first reply in a conversation says it is the shop's automated assistant and that the vendor can take over.
- **Budgets.** Per conversation, 30 turns per hour. Per vendor, the monthly reply quota of the plan (§3.7) and a daily token budget as a safety stop.
- **Logs.** Prompts and outputs are kept for 30 days with personal data redacted. A vendor can turn this off.

### 8.5 Language

- Detect the language of each message and reply in the customer's language when the evaluation (§12.4) shows good quality for it, otherwise in English. The shop's `languages` setting lists the languages the agent may use (`en` and `fr` today).
- Prices are always formatted with `formatMoney` in the shop's currency and locale.
- `@selly/money` parses amounts and quantities the way vendors write them ("20", "20.00", "20k") and keeps them as minor units. Property-based tests cover the parser.
- Options are normalised through synonyms: black and noir, "42", "T42", "size 42".

### 8.6 Restocking from a photo

- **Model.** A multimodal LLM with structured output (JSON Schema). It returns `title`, `description` (at most 300 characters), `category`, `price`, `variants` and `stock`. Each field carries a `confidence` and a `from` value: `text`, `image`, `price_tag` or `inferred`.
- **Where values come from.** Prices and quantities come from the vendor's words. A price read from a visible tag is flagged as such. Nothing is published before the vendor confirms (ADR-12).
- **Ambiguities** become questions with buttons.
- **Matching.** When a similar product exists (trigram similarity on title and category), the agent asks whether this is a restock.
- **Images.** Core re-encodes every image with sharp, removes EXIF data, produces 320, 640 and 960 px widths in WebP and AVIF, and keeps the private original for 30 days.
- **Storage layout.** Uploads: `vendors/<vendor id>/uploads/<uuid>.<ext>` in the private bucket, written by the browser with a presigned PUT whose type and size are signed. Public images: `vendors/<vendor id>/images/<image id>/<width>.<webp|avif>`. Voice notes: `chat-audio/<yyyy-mm>/<uuid>.<ext>`, private. HEIC is not accepted: iOS converts photos to JPEG when a page picks them.

### 8.7 Model choice and cost

- **Needs.** Tool calling, structured output, vision, multilingual replies, a median latency under 3 seconds, and a low cost per turn.
- **Tiers.** A fast tier for replies and extraction, a cheaper tier for summaries.
- **Provider.** `LlmProvider` stays pluggable, with two providers configured so that one can take over when the other fails.
- **Caching.** Provider prompt caching for the fixed system prompt and the tool definitions.
- **Cost tracking.** Tokens and an estimated cost are recorded in `agent.llm_calls`.
- **Plan check.** The plan limits of §3.7 assume about 0.004 per agent reply. Measure the real average per reply during a pilot, and adjust the limits or the prices if it is more than 0.006.

---

## 9. Security, privacy and compliance

### 9.1 Threats and controls

| Asset                                       | Threat                                                                                      | Controls                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where the vendor's money goes               | An attacker with a stolen session links their own payout account or changes the destination | Starting payout onboarding needs a step-up (the password, less than 10 minutes old). The connected account is created once per vendor and bound to the vendor id. Every change writes an audit record and a `payouts.updated` notice to the dashboard.                                                                                                                                                                                                               |
| Vendor accounts                             | Credential stuffing, password guessing, a stolen session, a reset-link takeover             | scrypt hashes with per-password salt. Constant-time comparison. 20 attempts a minute per IP on auth routes. The same error for an unknown email and a wrong password, with the same work done. Sessions are httpOnly, Secure, SameSite=Lax cookies with Origin checks, a 30-day rolling expiry and a device list. Reset tokens are random, stored hashed, valid 1 hour, single-use, and a reset revokes every session. A password change revokes the other sessions. |
| Stripe credentials                          | Leaked secret key or webhook secret                                                         | Read from the environment only, never logged, never returned by the API, and absent from the repository. `.env` files are git-ignored. Use restricted keys where Stripe allows. Rotate any key that was ever pasted into a chat or an issue.                                                                                                                                                                                                                         |
| Payments and stock                          | Fake payments (a forged webhook, a faked return to a page), overselling                     | Paid only on a verified webhook or core's own lookup of the session, matched by `(provider, provider_session_id)`, with amount and currency checked. Duplicate event ids are dropped. Conditional updates and reservations.                                                                                                                                                                                                                                          |
| Webhook endpoint                            | Unsigned or replayed requests                                                               | Raw-body signature verification with the SDK (which also checks the timestamp tolerance), no other credential accepted.                                                                                                                                                                                                                                                                                                                                              |
| Card data                                   | PCI scope                                                                                   | Customers type card numbers on Stripe's hosted page only. Selly stores no card data.                                                                                                                                                                                                                                                                                                                                                                                 |
| Subscription limits                         | A vendor bypasses a limit, or a downgrade leaves them over it                               | Limits are checked in core, never in the browser or the agent. Downgrades are refused while usage is over the lower plan.                                                                                                                                                                                                                                                                                                                                            |
| The agent                                   | Prompt injection, data leaks, runaway cost                                                  | Tools chosen by role, context set by the server, output filter, rate limits, quota and budgets (§8.4).                                                                                                                                                                                                                                                                                                                                                               |
| Chat sessions                               | Token theft, spam, scraping                                                                 | Bearer tokens of 128 bits, stored hashed, expiring after 30 days of inactivity. Rate limits per IP and per token, message size caps. The browser never sends a vendor id.                                                                                                                                                                                                                                                                                            |
| Customer data (name, phone, email, address) | Exposure to other vendors, logs                                                             | Customers belong to one vendor. Every query is filtered by vendor. Phone numbers and emails are masked in logs. Retention limits (§9.3).                                                                                                                                                                                                                                                                                                                             |
| Uploads                                     | Malicious files, SSRF                                                                       | Presigned uploads with type and size limits. Every image is re-encoded. The server never fetches a URL given by a user.                                                                                                                                                                                                                                                                                                                                              |
| Development provider                        | The fake checkout used in production                                                        | Core refuses to start with `PAYMENT_PROVIDER=fake` in production unless `ALLOW_DEV_SECRETS` is set, and the `/api/v1/dev/*` routes exist only with the fake provider outside production.                                                                                                                                                                                                                                                                             |

### 9.2 Meta platform rules (when the channels return)

Not in force for the web chat. When a Meta adapter is added (§3.9), re-check Meta's current rules: business-specific AI only with a disclosure and a path to the vendor, replies inside the 24-hour window and approved templates outside it, no marketing broadcasts.

### 9.3 Privacy

- **Minimise.** Chat visitors are anonymous until they order. An order asks for a name, a phone number, optionally an email (for the Stripe receipt) and, for delivery, an address. The agent never asks for anything else.
- **Retention defaults.** Conversations 90 days, LLM logs 30 days, image originals and voice notes 30 days, orders 2 years (vendor bookkeeping), a suspended shop's data 90 days.
- **Requests.** Access and deletion requests go through the vendor from the dashboard (by support in the MVP).
- **Law.** Privacy law depends on where the vendor and the customer are (for example GDPR in the EU, CCPA in California). Check the duties for the markets you launch in.

### 9.4 Regulatory position (to confirm with counsel)

- Selly never holds card data. Customer payments are destination charges: Stripe moves the funds to the vendor's connected account, and the platform account is the charge's merchant of record in Stripe's model. Check with counsel and Stripe what that means for liability, refunds and disputes in each market.
- Stripe Connect has its own terms for platforms (onboarding, supported countries, prohibited businesses). A vendor must be in a country where Express accounts are available.
- Questions for counsel: marketplace or platform licensing in the launch markets, tax handling for platform fees and subscriptions, consumer protection and refunds when the vendor pays refunds, invoicing duties for vendors.

---

## 10. Non-functional requirements

Targets for the pilot. Each one has a check.

| Area                  | Target                                                                                                 | Check                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Storefront weight     | HTML ≤ 40 KB gzip, JavaScript ≤ 150 KB gzip before the chat and cart load, first product image ≤ 60 KB | Lighthouse CI budgets                     |
| Chat widget weight    | ≤ 40 KB gzip, loaded after first interaction or idle                                                   | bundle analysis in CI                     |
| Storefront speed      | LCP ≤ 2.5 s at p75 on a mid-range phone over "Slow 4G". Product pages usable without JavaScript.       | Playwright and Lighthouse with throttling |
| Checkout              | the order page is interactive ≤ 3 s on Slow 4G; payment shown ≤ 2 s after settlement is detected       | end-to-end test with the fake provider    |
| Chat reply (text)     | p50 ≤ 4 s, p95 ≤ 10 s from message accepted to reply published                                         | traces                                    |
| Voice note reply      | p95 ≤ 12 s                                                                                             | traces                                    |
| Restock draft ready   | p95 ≤ 20 s                                                                                             | traces                                    |
| Payment detection     | p95 ≤ 5 s with webhooks, ≤ 10 s by the reconciler                                                      | metrics                                   |
| API reads             | p95 ≤ 200 ms server time                                                                               | metrics                                   |
| Order creation        | p95 ≤ 1 s (no payment provider call); session creation p95 ≤ 3 s including Stripe                      | metrics                                   |
| Availability          | 99.5 % per month                                                                                       | uptime checks                             |
| Capacity (assumption) | 200 vendors, 50,000 chat messages and 2,000 orders per day, on one region and one database             | load test                                 |
| Accessibility         | WCAG 2.2 AA on storefront, chat and checkout; text at least 16 px; tap targets at least 44 px          | axe in CI                                 |
| Languages             | English by default, French through `t(fr, en)`                                                         | i18n check in CI                          |

---

## 11. Deployment and operations

### 11.1 Topology

- **Region.** One region close to most users. Stripe webhooks need a public HTTPS URL for core.
- **CDN** in front of web and images. Storefront pages are cached for 30 seconds with stale-while-revalidate. Images and static assets are cached for a year under content-hashed URLs. Checkout, chat and dashboard are never cached.
- **Containers.**
  - `web` (Next.js) and `core` (API and background work): at least one instance each. Background work runs on the job leader only (§3.5).
  - `agent` (API, SSE and jobs): at least one instance. SSE connections are long-lived, so size instances for open streams, and keep idle timeouts above 60 seconds on the load balancer.
- **PostgreSQL 18**, managed, with daily backups and point-in-time recovery. A direct connection serves LISTEN/NOTIFY and the leader lock, a pooled one serves requests.
- **Object storage.** A private bucket for originals and audio, a public bucket behind the CDN for image variants.
- **Routing on one domain.** `/api/v1/chat/*`, `/api/v1/conversations*` and `/api/v1/assistant*` go to the agent. Other `/api/v1/*` paths go to core. Everything else goes to web. `/internal/*` is never routed from the internet.
- **Stripe webhook endpoints.** Both use the URL `https://<core host>/api/v1/webhooks/stripe`. (1) An event destination with **Events from: Your account**, snapshot (v1) payload, for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` and, for the plan subscriptions, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`; its secret is `STRIPE_WEBHOOK_SECRET`. (2) An event destination with **Events from: Your account** and a thin (v2) payload, for `v2.core.account[requirements].updated`, `v2.core.account[configuration.merchant].capability_status_updated` and `v2.core.account[configuration.recipient].capability_status_updated` (v2 events of connected accounts use the **Your account** scope). (3) Optionally, an event destination with **Events from: Connected accounts** for the v1 `account.updated` event. Destinations (2) and (3) each have their own signing secret, and core holds only one more, `STRIPE_CONNECT_WEBHOOK_SECRET`, so configure one of them. Core accepts a signature made with either secret, and refreshes the account from Stripe on a v2 account event. The reconciler and the payout status read on `GET /vendors/me/payouts` cover a missed account event. In development, `stripe listen --forward-to localhost:4000/api/v1/webhooks/stripe` forwards v1 events.

### 11.2 Environments

| Environment | Payments                                                                              | Email                                                | LLM                                                     |
| ----------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| local       | `PAYMENT_PROVIDER=fake` (no Stripe account), or Stripe test keys with `stripe listen` | `EMAIL_PROVIDER=log` (links printed in the core log) | scripted provider, or a real one with a development key |
| staging     | Stripe test mode, a real webhook endpoint, test Express accounts                      | `resend`, or `log`                                   | real, with a development budget                         |
| production  | Stripe live mode                                                                      | `resend`                                             | real, with budgets and alerts                           |

### 11.3 Configuration

Core reads its environment in `apps/core/src/config.ts`. The variables that matter for payments, accounts and email:

| Variable                         | Default                              | Notes                                                                         |
| -------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| `PAYMENT_PROVIDER`               | `fake`                               | `fake` or `stripe`. `fake` is refused in production.                          |
| `STRIPE_SECRET_KEY`              | empty                                | required with `stripe`                                                        |
| `STRIPE_WEBHOOK_SECRET`          | empty                                | required with `stripe`; `whsec_...` from the dashboard or `stripe listen`     |
| `STRIPE_PUBLISHABLE_KEY`         | empty                                | listed for completeness; Checkout is redirect-based, so core does not read it |
| `PLATFORM_FEE_BPS`               | `0`                                  | 0 to 3000, applied to orders as the Connect application fee                   |
| `PLATFORM_CURRENCY`              | `USD`                                | currency of plan prices                                                       |
| `STRIPE_CONNECT_COUNTRY_DEFAULT` | `US`                                 | country of a new Express account when the vendor does not choose one          |
| `RECONCILE_INTERVAL_MS`          | `5000`                               | reconciler period                                                             |
| `LATE_PAYMENT_INTERVAL_MS`       | `600000`                             | late-payment check; 0 turns it off                                            |
| `EMAIL_PROVIDER`, `EMAIL_FROM`   | `none`, `Selly <no-reply@selly.app>` | `none`, `log` or `resend`                                                     |
| `APP_BASE_URL`                   | `http://localhost:3000`              | used in Stripe return URLs and emailed links                                  |
| `TRUST_PROXY`                    | `1`                                  | how many proxies in front of core are believed for the client IP              |

Other variables (database, object storage, `SERVICE_TOKENS`, `EVENTS_HMAC_SECRET`, Web Push keys, LLM and ASR settings) are unchanged from v0.3; see `.env.example`. In production core refuses to start with a missing or dev `SERVICE_TOKEN_AGENT`. Secrets come from the host's secret manager. `.env` files are for local development only and are git-ignored. Plan prices and limits are data (`core.plans`), not configuration.

### 11.4 Observability

- **Logs.** pino JSON logs with redaction (tokens, secrets, Stripe keys, full phone numbers and emails). One trace id flows from web to core to agent.
- **Traces and metrics.** OpenTelemetry.
- **Business metrics.** Chats opened, agent latency (p50, p95), tool error rate, orders created and paid, conversion (chat → order → paid), time to settlement, webhook failures and duplicate rate, reconciler settlements (a high count means webhooks are not arriving), payout status by vendor, LLM tokens and cost per vendor and per plan, subscriptions by status, trial to paid conversion, renewals on time.
- **Alerts.** Settlement lag, webhook signature failures, LLM error spikes, a vendor whose Stripe account became restricted, outbox backlog, a vendor above 100 % of the reply quota, average agent cost above the plan assumption (§8.7).

### 11.5 CI and releases

- **Every pull request.** Biome (`pnpm lint`), typecheck (`pnpm typecheck`), the test suite (`pnpm test`, which includes the `api.json` contract checks), a migration dry run on a throwaway database, a secret scan.
- **Releases.** Merging to `main` deploys to staging. A tag deploys to production.
- **Migrations** run before the new version starts and must work with the version still running: expand, migrate, then contract.

---

## 12. Delivery

### 12.1 Ownership

| Path                                         | Reviewers                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| `apps/web`, `packages/ui`                    | whoever owns the web app, plus core for API use                                 |
| `apps/agent`                                 | agent owner, plus core for client use                                           |
| `apps/core`, `packages/db`, `packages/money` | core owner; agent owner for `packages/money`, which the agent also uses         |
| `packages/contracts`, `docs/api.json`        | everyone consuming the contract; breaking changes need each consumer's approval |
| `docs`, `.kiro`                              | everyone                                                                        |

A `CODEOWNERS` file enforces this.

### 12.2 How it was built with Kiro

The Stripe and email conversion was done as a spec-driven change: `.kiro/specs/stripe-email-auth` holds the requirements, the design (the contract between workstreams, including the schema, the provider interface, the routes and the configuration) and the task list. `.kiro/steering` holds the rules every change follows (Stripe only, money as minor units, English first, keep typecheck, lint and tests green). The design file is the source this document and `api.json` were checked against, and core's tests validate responses against `api.json`.

### 12.3 Order of work

1. Money and contracts (`@selly/money`, error codes), then the database schema from scratch.
2. Accounts and sessions, then the payment provider interface with the fake provider, so every flow can be tested with no network.
3. Orders, Checkout Sessions, settlement, webhooks and the reconciler.
4. Connect Express payouts and the plan subscription payments.
5. Web, agent and documentation brought in line with the contract.
6. Run against Stripe test mode with the Stripe CLI before any live key is used.

### 12.4 Agent evaluation

- Build a set of at least 100 realistic messages in the languages the shop supports: typos, mixed languages, voice note transcripts. Each one has the expected intent, the expected tool calls and the key facts.
- Measure intent accuracy, correct tools and parameters, factual accuracy of prices and stock (it must be 100 %, from tools), language fit, reply length, latency and cost per reply.
- Run the set on every prompt or model change and keep the results per model and prompt version. The cases live in `apps/agent/eval`.

---

## 13. Testing strategy

| Layer            | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Tools                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| Unit             | money arithmetic and formatting, amount parsing, state machines, plan price checks (periods, discounts), password hashing                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Vitest                                       |
| Property-based   | **P1** money arithmetic never produces a float or a negative amount, and `applyBps` never exceeds the amount. **P2** concurrent reservations never make `reserved > on_hand`. **P3** order, payment and subscription states only follow the diagrams of §4.4. **P4** settlement is idempotent: any number of webhooks and reconciler passes give exactly one paid transition. **P5** every price in an agent reply appears in that turn's tool results. **P6** a subscription period is extended exactly once per paid payment, by exactly the months paid, and the invoice price equals a plan price. | fast-check                                   |
| Integration      | core in-process on PGlite, with the fake provider, or a fake Stripe client that records calls and signs webhooks with the SDK's own test-header generator; a fake LLM                                                                                                                                                                                                                                                                                                                                                                                                                                  | Vitest, Fastify inject                       |
| Contract         | every core response checked against `docs/api.json` (`assertContract`); internal routes checked against their documented scopes                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Ajv, Vitest                                  |
| Agent            | scripted LLM scenarios with fixed tool sequences; the evaluation set with real models, on demand                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Vitest, evaluation harness                   |
| End to end       | storefront → chat → order → fake checkout paid → confirmed in the chat; sign-up → shop → trial → payout onboarding → plan payment; vendor takes over a chat                                                                                                                                                                                                                                                                                                                                                                                                                                            | Playwright, real core with the fake provider |
| Stripe test mode | one manual pass with test keys, the test card and `stripe listen`, including an onboarding of a test Express account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Stripe CLI                                   |
| Security         | secret scan, dependency audit, redaction tests (no token, key or password in any log)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | CI                                           |

---

## 14. Risks and open questions

### 14.1 Risks

| Risk                                                                         | Impact                                                        | Likelihood | Mitigation                                                                                                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Destination charges put refund and dispute liability on the platform account | losses on chargebacks                                         | medium     | Review Stripe's guidance for the chosen charge type before launch; keep the platform fee and plan prices consistent with that risk; add a refund action and dispute alerts          |
| Vendors do not finish Express onboarding                                     | shops that cannot take orders                                 | high       | payout step in the onboarding wizard, a banner and `payouts_missing` reason on the shop, reminders; the shop still answers questions                                                |
| Webhooks not reaching core (wrong URL or secret, firewall)                   | delayed confirmation                                          | medium     | the reconciler settles orders within seconds, and re-reads a plan subscription whose period ended in the last day; alert on a high reconciler count                                 |
| A restricted Stripe account (requirements due)                               | orders refused                                                | medium     | `account.updated` mirror, `payouts.updated` dashboard event, `requirements_due` shown to the vendor                                                                                 |
| Vendors miss chats because there is no messaging-app notification            | slow answers, lost sales                                      | high       | Web Push on the installed PWA, email alerts on Pro and Business, an honest handoff message to the customer; WhatsApp channel later                                                  |
| Chat on the website brings little traffic                                    | the agent never gets used                                     | medium     | shop links are shared where vendors already sell; `?chat=open` links; the channel adapter allows more channels later                                                                |
| Plan renewals fail (declined card)                                           | a vendor is suspended while still willing to pay              | medium     | Stripe retries with smart retries, 7 days of grace counted from the end of the paid period, the portal lets the vendor fix the card, `invoice.paid` reopens the shop at once        |
| Plan prices or limits are wrong                                              | losses on agent cost, or vendors who do not pay               | medium     | cost per reply tracked (§8.7); a small pilot; prices in the database                                                                                                                |
| Free-trial abuse with new emails                                             | lost revenue and agent cost                                   | medium     | one trial per account email and per shop, the Pro reply cap during the trial, review of unusual signups                                                                             |
| No email verification on sign-up                                             | fake or mistyped addresses, a reset email going to a stranger | medium     | out of scope for the MVP (design.md §8); reset links only go to the address on the account; add verification before opening sign-up widely                                          |
| Next.js JavaScript weight on slow networks                                   | slow storefront                                               | medium     | server components, lazy chat and cart, 150 KB budget enforced in CI (§10)                                                                                                           |
| Weak understanding of less common languages (text and voice)                 | wrong answers                                                 | medium     | evaluation gate, English fallback, handoff                                                                                                                                          |
| Stock held by fake orders                                                    | stock blocked                                                 | low        | caps, rate limits, phone required, short expiry                                                                                                                                     |
| A shop that prices in a currency its Stripe account cannot settle            | failed sessions                                               | low        | currency list limited to Stripe-supported two-decimal and zero-decimal currencies; the connected account's country decides what it can charge, so show Stripe's error to the vendor |

### 14.2 Questions for Stripe and counsel

1. Which charge type fits the product long term: destination charges as built, or direct charges (which move more liability to the vendor)?
2. Which countries will the first vendors be in, and are Express accounts available there?
3. Who owns refunds and disputes in the vendor terms, and what notices must the platform show?
4. What tax duties apply to the platform fee and the plan payments in the launch markets, and is Stripe Tax worth turning on?

### 14.3 Questions for the team

1. Plan prices and limits (§3.7): are they right for the pilot vendors?
2. Do we offer a free plan or usage-based billing next to the three subscription tiers?
3. Is "the vendor's website" the Selly storefront (assumed here), or must the chat also run on a vendor's own domain? The Business plan lists the embed as planned after the MVP.
4. Should a refund action be built into the dashboard before launch?
5. Final product name and domain.

---

## 15. Repository layout

```
selly/
├─ apps/
│  ├─ web/        Next.js (React): storefront /s/{slug}, chat widget, checkout /c/{token}, dashboard PWA /app, /pricing, /help
│  ├─ core/       Fastify API and background work
│  │              src/modules/{auth,vendors,catalog,inventory,orders,payments,payouts,subscriptions,media,events}
│  └─ agent/      Fastify API (chat, inbox, assistant) and jobs
│                 src/{chat,channels,conversations,engine,tools,asr,quota,core,store}, eval/
├─ packages/
│  ├─ contracts/  shared types, error codes, schemas
│  ├─ db/         Drizzle schemas (core, agent), migrations, seed data (including the plans)
│  ├─ money/      minor units, ISO 4217 exponents, formatting, platform fee arithmetic
│  ├─ ui/         React components, Tailwind preset, icons, the chat widget
│  └─ config/     tsconfig, Biome and Vitest presets
├─ infra/         deployment and demo files
├─ docs/
│  ├─ architecture.md   this document
│  ├─ api.json          OpenAPI 3.1 contract with every request and response
│  └─ landing-image-prompts.md
└─ .kiro/         steering and specs (specs/stripe-email-auth)
```

---

## 16. Using this document with Kiro

- **Steering, always included.** `.kiro/steering/product.md`: the rules every change follows (Stripe only, money as integer minor units plus ISO 4217, English first with `t(fr, en)`, the spec path, green typecheck, lint and tests).
- **Specs.** `.kiro/specs/stripe-email-auth` holds the requirements, the design (the contract between workstreams) and the tasks. When a change deviates from the design, change the design too.
- **Prompting pattern.** Point Kiro at the section and the files: "implement §3.7 'Connect Express onboarding' in `apps/core/src/modules/payouts`, following design.md section 4, and extend `docs/api.json` so `assertContract` passes."
- **Checks.** After a change, run `pnpm typecheck`, `pnpm lint` and `pnpm test`.

---

## 17. References

- Stripe Checkout Sessions: https://docs.stripe.com/api/checkout/sessions
- Stripe Connect destination charges: https://docs.stripe.com/connect/destination-charges
- Stripe Connect Express accounts: https://docs.stripe.com/connect/express-accounts
- Stripe webhooks and signatures: https://docs.stripe.com/webhooks
- Stripe idempotent requests: https://docs.stripe.com/api/idempotent_requests
- Stripe supported currencies: https://docs.stripe.com/currencies
- Stripe testing and the Stripe CLI: https://docs.stripe.com/testing, https://docs.stripe.com/stripe-cli
- OWASP password storage cheat sheet (scrypt parameters): https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- RFC 9457, Problem Details for HTTP APIs: https://www.rfc-editor.org/rfc/rfc9457
- OpenAPI 3.1: https://spec.openapis.org/oas/v3.1.0
- Server-Sent Events: https://html.spec.whatwg.org/multipage/server-sent-events.html
