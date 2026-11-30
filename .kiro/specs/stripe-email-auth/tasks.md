# Tasks

- [x] 1. Foundations: `@selly/money`, `@selly/contracts` errors, `@selly/db` schema and fresh migrations
- [x] 2. Delete `packages/nwc`, `packages/nostr`, wallet/rates/secrets modules
- [x] 3. Core: email/password auth module (signup, login, step-up, reset, change, sessions, introspect)
- [x] 4. Core: payment provider seam (Stripe + fake), `payments` settlement, reconciler, webhook route
- [x] 5. Core: Stripe Connect payouts module; orders, checkout, subscriptions, vendors, alerts, metrics moved to the new money model
- [x] 6. Core: tests (auth, payments, orders, subscriptions, dashboard, hardening, internal API) green
- [x] 7. Web: auth pages, checkout, payouts, billing, onboarding, i18n default English, route renames, copy cleanup
- [x] 8. Agent: types, fake core, tools, prompts, evals, tests without Bitcoin
- [x] 9. Infra, env files, docker, CI, scripts, demo seed, README, architecture docs, judges notes
- [x] 10. Final sweep: `git grep -i -E 'bitcoin|lightning|nwc|nostr|sat\b|sats|btc|xof|lnurl|bolt11'` is empty (except this spec and changelog); typecheck, lint, test, build pass
- [x] 11. Move Selly plans to Stripe Billing subscriptions (Checkout subscription mode, customer portal, invoice history)
- [x] 12. Translate remaining French-only fixtures; Kiro hooks (secret guard, removed-concepts scan, verify-before-done)
- [x] 13. Run the stack on real Postgres, live API check, screenshots in docs/screenshots
