// What core does with a Stripe event (design.md section 4). The route (index.ts) verifies the signature first.
import { core } from '@selly/db';
import { and, eq } from '@selly/db/orm';
import type { Context } from '../../context';
import { mirrorAccount } from '../payouts/service';
import {
  handleCheckoutCompleted,
  handleInvoiceFailed,
  handleInvoicePaid,
  handleSubscriptionEvent,
  isSubscriptionSession,
} from '../subscriptions/stripe-billing';
import type { CheckoutLookup, StripeEventLike } from './provider';
import { type SettleResult, settlePayment } from './service';
import { accountStatusOfV1 } from './stripe';
import { parseInvoice, parseSubscription } from './subscription-shapes';

type Provider = 'stripe' | 'fake';

/** Settles the order payment that owns this session. An unknown session is `unknown`. */
export async function settleSession(
  ctx: Context,
  input: {
    provider: Provider;
    sessionId: string;
    found: Pick<CheckoutLookup, 'paymentIntentId' | 'amount' | 'currency'>;
  },
): Promise<SettleResult> {
  return settlePayment(ctx, {
    provider: input.provider,
    providerSessionId: input.sessionId,
    paymentIntentId: input.found.paymentIntentId,
    amount: input.found.amount,
    currency: input.found.currency,
  });
}

type SessionObject = {
  id?: string;
  mode?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  payment_intent?: string | { id?: string } | null;
  metadata?: Record<string, string> | null;
};

/** `processed`, `duplicate` (this event id was handled before) or `ignored` (a type core does not use). */
export async function handleStripeEvent(
  ctx: Context,
  event: StripeEventLike,
  provider: Provider = 'stripe',
): Promise<'processed' | 'duplicate' | 'ignored'> {
  // Claim the event id first, so a replay (or two deliveries racing) is handled once. A failure gives the claim
  // back, so Stripe's retry is handled again.
  const claimed = await ctx.db
    .insert(core.stripeEvents)
    .values({ id: event.id, type: event.type, receivedAt: ctx.now() })
    .onConflictDoNothing()
    .returning({ id: core.stripeEvents.id });
  if (claimed.length === 0) return 'duplicate';
  try {
    return await dispatch(ctx, event, provider);
  } catch (err) {
    await ctx.db.delete(core.stripeEvents).where(eq(core.stripeEvents.id, event.id));
    throw err;
  }
}

async function dispatch(
  ctx: Context,
  event: StripeEventLike,
  provider: Provider,
): Promise<'processed' | 'ignored'> {
  const object = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const s = object as SessionObject;
      // Selly's own plan: a Checkout Session in subscription mode. The invoice.paid event carries the money.
      if (isSubscriptionSession(s)) {
        await handleCheckoutCompleted(ctx, s);
        return 'processed';
      }
      // A card payment is `paid` at once. A delayed method completes the session unpaid and pays later, with the
      // async_payment_succeeded event.
      if (!s.id || s.payment_status !== 'paid') return 'ignored';
      const result = await settleSession(ctx, {
        provider,
        sessionId: s.id,
        found: {
          paymentIntentId:
            typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id,
          amount: s.amount_total ?? undefined,
          currency: s.currency?.toUpperCase(),
        },
      });
      if (result === 'unknown')
        ctx.log.warn({ session: s.id }, 'Stripe paid a session core does not know');
      return 'processed';
    }
    case 'checkout.session.expired': {
      const s = object as SessionObject;
      if (!s.id) return 'ignored';
      await expireSession(ctx, provider, s.id);
      return 'processed';
    }
    case 'invoice.paid': {
      await handleInvoicePaid(ctx, parseInvoice(object));
      return 'processed';
    }
    case 'invoice.payment_failed': {
      await handleInvoiceFailed(ctx, parseInvoice(object));
      return 'processed';
    }
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      await handleSubscriptionEvent(
        ctx,
        parseSubscription(object),
        event.type === 'customer.subscription.deleted',
      );
      return 'processed';
    }
    case 'account.updated': {
      const id = (object as { id?: string }).id;
      if (!id) return 'ignored';
      await mirrorAccount(
        ctx,
        id,
        accountStatusOfV1(object as Parameters<typeof accountStatusOfV1>[0]),
      );
      return 'processed';
    }
    default: {
      // v2 (thin) account events, e.g. `v2.core.account[requirements].updated` and
      // `v2.core.account[configuration.merchant].capability_status_updated`, only point at the account:
      // the current state is read from Stripe.
      if (!event.type.startsWith('v2.core.account[')) return 'ignored';
      const id = (object as { id?: string }).id;
      if (!id) return 'ignored';
      await mirrorAccount(ctx, id, await ctx.payments.accountStatus(id));
      return 'processed';
    }
  }
}

/** Stripe ended a session. The payment is expired; the order itself waits for its own deadline. */
async function expireSession(ctx: Context, provider: Provider, sessionId: string) {
  const { payments } = core;
  await ctx.db
    .update(payments)
    .set({ status: 'expired' })
    .where(
      and(
        eq(payments.provider, provider),
        eq(payments.providerSessionId, sessionId),
        eq(payments.status, 'pending'),
      ),
    );
}
