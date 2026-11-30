// What core does with a Stripe event (design.md section 4). The route (index.ts) verifies the signature first.
import { core } from '@selly/db';
import { and, eq } from '@selly/db/orm';
import type { Context } from '../../context';
import { mirrorAccount } from '../payouts/service';
import { settleSubscriptionPayment } from '../subscriptions/billing';
import type { CheckoutLookup, StripeEventLike } from './provider';
import { type SettleResult, settlePayment } from './service';
import { accountStatusOfV1 } from './stripe';

type Provider = 'stripe' | 'fake';

/**
 * Settles whichever of an order payment or a subscription payment owns this session. `kind` (from the session's
 * metadata) says which to try first; an unknown session is `unknown`.
 */
export async function settleSession(
  ctx: Context,
  input: {
    provider: Provider;
    sessionId: string;
    kind?: string | undefined;
    found: Pick<CheckoutLookup, 'paymentIntentId' | 'amount' | 'currency'>;
  },
): Promise<SettleResult> {
  const args = {
    provider: input.provider,
    providerSessionId: input.sessionId,
    paymentIntentId: input.found.paymentIntentId,
    amount: input.found.amount,
    currency: input.found.currency,
  };
  const order = () => settlePayment(ctx, args);
  const subscription = () => settleSubscriptionPayment(ctx, args);
  const [first, second] =
    input.kind === 'subscription' ? [subscription, order] : [order, subscription];
  const result = await (first as () => Promise<SettleResult>)();
  if (result !== 'unknown') return result;
  return (second as () => Promise<SettleResult>)();
}

type SessionObject = {
  id?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  payment_intent?: string | { id?: string } | null;
  metadata?: { kind?: string } | null;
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
      // A card payment is `paid` at once. A delayed method completes the session unpaid and pays later, with the
      // async_payment_succeeded event.
      if (!s.id || s.payment_status !== 'paid') return 'ignored';
      const result = await settleSession(ctx, {
        provider,
        sessionId: s.id,
        kind: s.metadata?.kind,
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
  const { payments, subscriptionPayments } = core;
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
  await ctx.db
    .update(subscriptionPayments)
    .set({ status: 'expired' })
    .where(
      and(
        eq(subscriptionPayments.provider, provider),
        eq(subscriptionPayments.providerSessionId, sessionId),
        eq(subscriptionPayments.status, 'pending'),
      ),
    );
}
