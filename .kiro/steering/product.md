# Selly

Chat-first storefronts with an AI sales agent, for vendors worldwide. pnpm + turbo monorepo: `apps/web` (Next.js),
`apps/core` (Fastify + Postgres/Drizzle), `apps/agent` (LLM sales and vendor assistant), `packages/*`.

Rules for every change:

- Payments are Stripe only (Checkout + Connect). Sign-in is email + password. No Bitcoin, Lightning, Nostr.
- Money is integer minor units plus an ISO 4217 currency. Never floats. Use `@selly/money`.
- UI is English by default; French through `t(fr, en)`. No country-specific copy.
- Spec and API contract: `.kiro/specs/stripe-email-auth/design.md`.
- Keep `pnpm typecheck`, `pnpm lint` and `pnpm test` green. Biome formats (`pnpm format`).
