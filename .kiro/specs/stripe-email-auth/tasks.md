# Tasks

- [ ] 1. Foundations: `@selly/money`, `@selly/contracts` errors, `@selly/db` schema and fresh migrations
- [ ] 2. Delete `packages/nwc`, `packages/nostr`, wallet/rates/secrets modules
- [ ] 3. Core: email/password auth module (signup, login, step-up, reset, change, sessions, introspect)
- [ ] 4. Core: payment provider seam (Stripe + fake), `payments` settlement, reconciler, webhook route
- [ ] 5. Core: Stripe Connect payouts module; orders, checkout, subscriptions, vendors, alerts, metrics moved to the new money model
- [ ] 6. Core: tests (auth, payments, orders, subscriptions, dashboard, hardening, internal API) green
- [ ] 7. Web: auth pages, checkout, payouts, billing, onboarding, i18n default English, route renames, copy cleanup
- [ ] 8. Agent: types, fake core, tools, prompts, evals, tests without Bitcoin
- [ ] 9. Infra, env files, docker, CI, scripts, demo seed, README, architecture docs, judges notes
- [ ] 10. Final sweep: `git grep -i -E 'bitcoin|lightning|nwc|nostr|sat\b|sats|btc|xof|lnurl|bolt11'` is empty (except this spec and changelog); typecheck, lint, test, build pass
