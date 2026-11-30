// Settlement and reconciliation for order payments (architecture.md sections 4.4, 7.3 and 7.6).
// An order is paid when Stripe says its Checkout Session is paid: from the webhook, or from the reconciler's own
// lookup. Both end in settlePayment, keyed on (provider, provider session id), and both are idempotent.
import { core } from '@selly/db';
import { and, eq, gt, inArray, lte } from '@selly/db/orm';
import type { Context } from '../../context';
import { audit, publishEvent } from '../events/outbox';
import * as inventory from '../inventory/service';

const { payments, orders, orderItems } = core;

export type SettleResult = 'settled' | 'duplicate' | 'unknown' | 'mismatch';
type Provider = (typeof payments.$inferSelect)['provider'];

/** The data of every order.* event. checkout_url lets the agent show the order card again. */
export function orderEventData(appBaseUrl: string, order: typeof orders.$inferSelect) {
  return {
    order_id: order.id,
    number: order.number,
    channel: order.channel,
    conversation_ref: order.conversationRef,
    total: { amount: order.totalAmount, currency: order.currency },
    checkout_url: `${appBaseUrl}/c/${order.publicToken}`,
  };
}

/**
 * A Checkout Session was paid. Matched by provider and session id. When the caller knows what Stripe charged
 * (`amount`, `currency`), it must equal what we asked for: a payment that does not match settles nothing.
 * Idempotent: a second call changes nothing.
 */
export async function settlePayment(
  ctx: Context,
  input: {
    provider: Provider;
    providerSessionId: string;
    paymentIntentId?: string | undefined;
    amount?: number | undefined;
    currency?: string | undefined;
  },
): Promise<SettleResult> {
  const now = ctx.now();
  return ctx.db.transaction(async (tx) => {
    const [pay] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.provider, input.provider),
          eq(payments.providerSessionId, input.providerSessionId),
        ),
      );
    if (!pay) return 'unknown';

    if (
      (input.amount !== undefined && input.amount !== pay.amount) ||
      (input.currency !== undefined && input.currency.toUpperCase() !== pay.currency)
    ) {
      ctx.log.error(
        {
          paymentId: pay.id,
          expected: [pay.amount, pay.currency],
          got: [input.amount, input.currency],
        },
        'payment does not match the amount we asked for: not settled',
      );
      await audit(tx, {
        actor: 'system',
        action: 'payment.mismatch',
        target: pay.orderId,
        details: {
          payment_id: pay.id,
          expected: { amount: pay.amount, currency: pay.currency },
          got: { amount: input.amount ?? null, currency: input.currency ?? null },
        },
      });
      return 'mismatch';
    }

    const claimed = await tx
      .update(payments)
      .set({
        status: 'paid',
        paidAt: now,
        providerPaymentIntentId: input.paymentIntentId ?? pay.providerPaymentIntentId,
      })
      .where(
        and(eq(payments.id, pay.id), inArray(payments.status, ['pending', 'expired', 'cancelled'])),
      )
      .returning({ id: payments.id });
    if (claimed.length === 0) return 'duplicate';

    const [order] = await tx.select().from(orders).where(eq(orders.id, pay.orderId)).for('update');
    if (!order) return 'unknown';

    let becamePaid = false;
    if (order.status === 'pending_payment') {
      await inventory.commit(tx, order.id, 'system');
      await tx
        .update(orders)
        .set({ status: 'paid', paidAt: now, updatedAt: now })
        .where(eq(orders.id, order.id));
      becamePaid = true;
    } else if (order.status === 'expired' || order.status === 'cancelled') {
      // A late payment: the customer paid a session that was open on their screen. Take the order if stock allows.
      if (await inventory.canReserve(tx, order.id)) {
        const items = await tx
          .select({ variantId: orderItems.variantId, quantity: orderItems.quantity })
          .from(orderItems)
          .where(eq(orderItems.orderId, order.id));
        await inventory.reserve(tx, order.id, items, 'system');
        await inventory.commit(tx, order.id, 'system');
        await tx
          .update(orders)
          .set({ status: 'paid', paidAt: now, updatedAt: now })
          .where(eq(orders.id, order.id));
        becamePaid = true;
      } else {
        await tx
          .update(orders)
          .set({ attention: 'paid_without_stock', updatedAt: now })
          .where(eq(orders.id, order.id));
      }
    } else {
      await tx
        .update(orders)
        .set({ attention: 'paid_twice', updatedAt: now })
        .where(eq(orders.id, order.id));
    }

    // Any other session still open for this order must not take a second payment.
    await tx
      .update(payments)
      .set({ status: 'cancelled' })
      .where(and(eq(payments.orderId, order.id), eq(payments.status, 'pending')));

    await audit(tx, {
      actor: 'system',
      action: becamePaid ? 'order.paid' : 'order.paid_attention',
      target: order.id,
      details: { payment_id: pay.id, provider_session_id: pay.providerSessionId },
    });
    if (becamePaid) {
      await publishEvent(tx, {
        type: 'order.paid',
        vendorId: order.vendorId,
        key: order.id,
        data: orderEventData(ctx.config.APP_BASE_URL, order),
        now,
      });
    }
    return 'settled';
  });
}

/** Ends sessions that can no longer be paid, outside any transaction. A failure is logged: the session expires alone. */
export async function expireSessions(
  ctx: Context,
  sessions: { provider: Provider; providerSessionId: string }[],
) {
  for (const s of sessions) {
    if (s.provider !== ctx.payments.name) continue;
    try {
      await ctx.payments.expireCheckout(s.providerSessionId);
    } catch (err) {
      ctx.log.warn(
        { err: String(err), session: s.providerSessionId },
        'could not expire the checkout',
      );
    }
  }
}

/** Unpaid and past its deadline: free the stock and tell the agent. A conditional update, so it runs once. */
export async function expireOrder(ctx: Context, orderId: string): Promise<boolean> {
  const now = ctx.now();
  const ended = await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({ status: 'expired', updatedAt: now })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'pending_payment')))
      .returning();
    const order = rows[0];
    if (!order) return null;
    await inventory.release(tx, order.id, 'system');
    const sessions = await tx
      .update(payments)
      .set({ status: 'expired' })
      .where(and(eq(payments.orderId, order.id), eq(payments.status, 'pending')))
      .returning({ provider: payments.provider, providerSessionId: payments.providerSessionId });
    await publishEvent(tx, {
      type: 'order.expired',
      vendorId: order.vendorId,
      key: order.id,
      data: orderEventData(ctx.config.APP_BASE_URL, order),
      now,
    });
    return sessions;
  });
  if (!ended) return false;
  await expireSessions(ctx, ended);
  return true;
}

/** How long past its deadline an order may wait for a provider that cannot be reached, before it expires anyway. */
const UNREACHABLE_PROVIDER_GRACE_MS = 30 * 60_000;

/**
 * One reconciliation pass (architecture.md section 7.3). Asks Stripe about every open session, settles the paid
 * ones, then expires orders past their deadline after one last look. Webhooks only make this faster.
 * An order whose session cannot be looked up waits up to 30 more minutes: a payment that arrives later is still
 * recorded (settlePayment accepts it on an expired order).
 */
export async function reconcileOnce(ctx: Context, log?: { warn: (o: object, m: string) => void }) {
  const now = ctx.now();
  const open = await ctx.db
    .select({ payment: payments })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(
      and(
        eq(payments.status, 'pending'),
        eq(orders.status, 'pending_payment'),
        eq(payments.provider, ctx.payments.name),
      ),
    )
    .limit(200);

  const lookupFailed = new Set<string>();
  for (const { payment } of open) {
    try {
      const found = await ctx.payments.lookupCheckout(payment.providerSessionId);
      if (found.status === 'paid') {
        await settlePayment(ctx, {
          provider: payment.provider,
          providerSessionId: payment.providerSessionId,
          paymentIntentId: found.paymentIntentId,
          amount: found.amount,
          currency: found.currency,
        });
      } else if (found.status === 'expired') {
        await ctx.db
          .update(payments)
          .set({ status: 'expired' })
          .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')));
      }
    } catch (err) {
      lookupFailed.add(payment.orderId);
      log?.warn({ err: String(err), payment: payment.id }, 'checkout lookup failed');
    }
  }

  const due = await ctx.db
    .select({ id: orders.id, expiresAt: orders.expiresAt })
    .from(orders)
    .where(and(eq(orders.status, 'pending_payment'), lte(orders.expiresAt, now)));
  let expired = 0;
  for (const o of due) {
    const waitForProvider =
      lookupFailed.has(o.id) &&
      now.getTime() < o.expiresAt.getTime() + UNREACHABLE_PROVIDER_GRACE_MS;
    if (!waitForProvider && (await expireOrder(ctx, o.id))) expired++;
  }

  return { checked: open.length, expired };
}

/** How long after its expiry a session is still looked up: payers sometimes pay a page they left open. */
export const LATE_PAYMENT_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Looks up sessions that expired or were cancelled in the last 24 hours (architecture.md section 4.4). One paid
 * late is still recorded: the order becomes paid if stock allows, or is flagged for a refund. Runs every few minutes
 * on the job leader.
 */
export async function reconcileLateOnce(
  ctx: Context,
  log?: { warn: (o: object, m: string) => void },
) {
  const now = ctx.now();
  const stale = await ctx.db
    .select()
    .from(payments)
    .where(
      and(
        inArray(payments.status, ['expired', 'cancelled']),
        eq(payments.provider, ctx.payments.name),
        gt(payments.expiresAt, new Date(now.getTime() - LATE_PAYMENT_WINDOW_MS)),
      ),
    )
    .limit(500);
  let settled = 0;
  for (const pay of stale) {
    try {
      const found = await ctx.payments.lookupCheckout(pay.providerSessionId);
      if (
        found.status === 'paid' &&
        (await settlePayment(ctx, {
          provider: pay.provider,
          providerSessionId: pay.providerSessionId,
          paymentIntentId: found.paymentIntentId,
          amount: found.amount,
          currency: found.currency,
        })) === 'settled'
      )
        settled++;
    } catch (err) {
      log?.warn({ err: String(err), payment: pay.id }, 'late checkout lookup failed');
    }
  }
  return { checked: stale.length, settled };
}
