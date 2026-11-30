# Contributing to Selly

Read [docs/architecture.md](docs/architecture.md) first, then the contract in [docs/api.json](docs/api.json). The spec for
the Stripe, email/password and multi-currency rewrite is
[`.kiro/specs/stripe-email-auth/design.md`](.kiro/specs/stripe-email-auth/design.md) (with `requirements.md` and
`tasks.md` next to it). The project rules for every change are in [`.kiro/steering`](.kiro/steering).

## Rules for every change

- **Payments are Stripe only** (Checkout and Connect Express). Sign-in is **email and password**.
- **Money is an integer in minor units plus an ISO 4217 currency.** Never a float. Use `@selly/money` (`packages/money`),
  and format with `formatMoney` in the web app.
- **The UI is English by default.** French goes through `t(fr, en)`. No country-specific copy.
- **Biome formats and lints.** Run `pnpm format` before you commit.
- **Keep `pnpm typecheck`, `pnpm lint` and `pnpm test` green.** CI runs them, plus the build and an OpenAPI lint.
- **Work against the contract.** If an endpoint changes, change `docs/api.json` and `docs/architecture.md` section 5 in the
  same pull request.
- **Never commit secrets:** Stripe keys (`sk_...`, `pk_...`, `whsec_...`), passwords, service tokens, `.env` files.

## Setup

Requirements: Node >= 24 (see `.nvmrc`), pnpm 10, Docker (for PostgreSQL and S3-compatible storage).

```
pnpm install
cp .env.example .env
docker compose up -d postgres storage storage-init
pnpm dev
```

| App             | Port | Folder     |
| --------------- | ---- | ---------- |
| web (Next.js)   | 3000 | apps/web   |
| core (Fastify)  | 4000 | apps/core  |
| agent (Fastify) | 4100 | apps/agent |

The web app proxies `/api/v1/chat/*`, `/api/v1/conversations*` and `/api/v1/assistant*` to the agent, and every other
`/api/v1/*` path to core. This mirrors production routing (architecture.md section 11.1).

Core applies the migrations and loads a demo shop at start (`MIGRATE_ON_START` and `SEED_DEMO`, on by default locally).
The demo shop is `maple-and-co`: http://localhost:3000/s/maple-and-co. A fuller one is made by
`pnpm --filter @selly/core exec tsx scripts/demo-shop.mts` (see the header of that script for `DEMO_EMAIL` and
`DEMO_PASSWORD`).

## Payments in development

By default `PAYMENT_PROVIDER=fake`: Stripe is simulated in memory, every vendor counts as onboarded, and a checkout is
"paid" through the dev routes `/api/v1/dev/fake-checkout/<session>[/pay]`. Nothing leaves your machine.

To use real Stripe in test mode, set `PAYMENT_PROVIDER=stripe`, `STRIPE_SECRET_KEY=sk_test_...`, and run:

```
stripe listen --forward-to localhost:4000/api/v1/webhooks/stripe
```

Copy the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`, then restart core. Pay with the test card
`4242 4242 4242 4242`, any future expiry, any CVC. The variables are described in [README.md](README.md) and
[.env.example](.env.example).

Core handles the Stripe events `checkout.session.completed`, `checkout.session.expired` and `account.updated` at
`POST /api/v1/webhooks/stripe` (raw body, signature checked, idempotent). A reconciler also polls open Checkout Sessions,
so a missed webhook is not fatal.

## Auth

Vendors sign up and sign in with email and password (`/api/v1/auth/signup`, `/login`, `/logout`, `/me`, `/step-up`,
`/password/forgot`, `/password/reset`, `/password/change`). The session is the `selly_session` httpOnly cookie.
State-changing requests need `Origin: <APP_BASE_URL>`. Set `EMAIL_PROVIDER=log` to see password-reset links in core's
log. An operator can set a password with the core CLI: `NEW_PASSWORD=... pnpm --filter @selly/core cli account:set-password --email <address>`.

## Testing against core from another package

Add `"@selly/core": "workspace:*"` to `devDependencies` and import from `@selly/core/testing`: `createTestApp`,
`createShop`, `createVendorSession` (a session cookie for a vendor), `assertContract`, `dispatchOnce` and others. Core
then runs in-process on PGlite with the fake payment provider and a clock the test controls.

## Working agreements

- Branch from `main`, open a pull request, keep it small. CI runs lint, typecheck, tests, build and the OpenAPI lint.
- Ownership by folder is in `.github/CODEOWNERS`. Ask the owner for a review when you change another area.
- Before an endpoint exists, mock against `docs/api.json` (for example with Prism:
  `npx @stoplight/prism-cli mock docs/api.json`).

## Commands

```
pnpm dev          # all apps
pnpm lint         # Biome
pnpm format       # Biome, write fixes
pnpm typecheck
pnpm test
pnpm build
```
