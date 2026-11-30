# Requirements: Stripe payments, email/password auth, international

Selly is a chat-first storefront platform: vendors sell through a storefront and an AI sales agent. This spec moves the
existing codebase (previously Bitcoin/Lightning, Nostr sign-in, XOF, French-first) to a product for an international
public.

## R1. Payments use Stripe, nothing else

1. WHEN a customer checks out, THE SYSTEM SHALL create a Stripe Checkout Session for the order and send the customer to
   it. Card data never touches Selly.
2. WHEN Stripe reports the session paid (webhook `checkout.session.completed`, or the reconciler's lookup), THE SYSTEM
   SHALL mark the order paid exactly once, commit stock, and emit `order.paid`.
3. WHEN an unpaid order passes its deadline, THE SYSTEM SHALL expire the Checkout Session and release the stock.
4. Vendors SHALL get paid through Stripe Connect (Express accounts). Orders are destination charges to the vendor's
   account, with an optional platform fee (`PLATFORM_FEE_BPS`).
5. A vendor who has not finished Stripe onboarding SHALL be unable to take orders (`PAYMENT_UNAVAILABLE`).
6. Selly's own subscription plans SHALL be paid with Stripe Checkout on the platform account, for 1, 3 or 12 months,
   keeping the existing trial, credit, grace and booked-plan rules.
7. `PAYMENT_PROVIDER=fake` SHALL simulate Stripe in development and tests, with no network access.

## R2. Email and password sign-in

1. A visitor SHALL be able to sign up with an email and password, sign in, sign out, and reset a forgotten password by
   email.
2. Passwords SHALL be 10 to 128 characters, hashed with scrypt, compared in constant time. Unknown emails and wrong
   passwords SHALL return the same error, in comparable time.
3. Sessions SHALL stay as HttpOnly cookies stored hashed. Sensitive actions (change password, change payout details,
   delete sessions of others) SHALL need a step-up: re-entering the password, valid 10 minutes.
4. Sign-in endpoints SHALL be rate limited per IP.

## R3. No Bitcoin anywhere

1. All Bitcoin, Lightning, NWC, Nostr, sats, BTC rates and wallet code, copy, env variables, docs, help pages and tests
   SHALL be removed. Packages `@selly/nwc` and `@selly/nostr` are deleted.

## R4. International

1. Money SHALL be stored as integer minor units with an ISO 4217 currency, per vendor (default USD). Formatting uses
   `Intl.NumberFormat`. There is no XOF special case and no exchange-rate module.
2. The UI default language SHALL be English; French stays available as a second language through the existing
   `t(fr, en)` mechanism. Default locale `en-US`, no country-specific copy (Senegal, Wolof, CFA, Orange Money, etc.).
3. Routes and identifiers SHALL be in English (`/pricing`, `/app/orders`, ...).
4. Phone numbers SHALL be E.164, with no country assumption.

## R5. Everything else keeps working

Catalog, inventory, AI drafts, agent chat, storefront, dashboard, push/email alerts, uploads, env variables other than
the Bitcoin ones. Typecheck, lint and tests pass.
