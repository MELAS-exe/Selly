// Selly's plans as Stripe Billing subscriptions on the platform account (design.md section 3, billing).
//
// Stripe owns the billing: Checkout (mode subscription) starts it, the Customer Portal changes the payment method,
// cancels and lists invoices, and Stripe charges each period and retries a failed card (smart retries). Core mirrors
// the result into `subscriptions` (plan, period, status) and `subscription_invoices` (history), from these events:
//
//   checkout.session.completed      link the Stripe subscription and customer to the vendor, set plan and period
//   invoice.paid                    extend the period, status active, add a row to the history
//   invoice.payment_failed          status grace (GRACE_DAYS after the paid period), add a failed row to the history
//   customer.subscription.updated   plan change, cancel_at_period_end, status
//   customer.subscription.deleted   suspended
//
// Before trusting an invoice or a subscription core checks its price and currency against the `plans` table.
import { core } from '@selly/db';
import { and, eq, gt, isNotNull, lt } from '@selly/db/orm';
import { uuidv7 } from 'uuidv7';
import type { Context, Database } from '../../context';
import { AppError } from '../../errors';
import { addMonths } from '../../util';
import { isUuid } from '../catalog/store';
import { audit } from '../events/outbox';
import type { SubscriptionSnapshot } from '../payments/provider';
import type { InvoiceSnapshot } from '../payments/subscription-shapes';
import { accountEmailOf, announce, CHECKOUT_EXPIRY_MS, findPlan } from './billing';
import { GRACE_DAYS } from './service';

const { subscriptions, subscriptionInvoices: si, billingCustomers, plans, vendors } = core;
type SubRow = typeof subscriptions.$inferSelect;
type PlanRow = typeof plans.$inferSelect;
type OurStatus = SubRow['status'];

const DAY_MS = 86_400_000;
/** The reconciler looks at a subscription again only when nothing wrote to it for this long. */
const RECONCILE_QUIET_MS = 30 * 60_000;

export type BillingResult = 'applied' | 'duplicate' | 'ignored' | 'unknown' | 'mismatch';

// ---------------------------------------------------------------------------------------------- vendor actions

/**
 * A Stripe Checkout Session in subscription mode for one plan and period, on the vendor's Stripe Customer (created
 * on the first purchase). A vendor whose Stripe subscription is still running changes plan in the portal instead.
 */
export async function createSubscriptionCheckout(
  ctx: Context,
  vendorId: string,
  input: { plan_id: string; months: number },
) {
  const plan = await findPlan(ctx.db, input.plan_id);
  const price = plan.periodPrices[String(input.months)];
  if (!price)
    throw new AppError('VALIDATION_FAILED', 'months must be 1, 3 or 12.', {
      errors: [{ field: 'months', message: 'Not allowed' }],
    });

  const [row] = await ctx.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.vendorId, vendorId));
  if (row?.stripeSubscriptionId && (await stillBilling(ctx, row)))
    throw new AppError(
      'ALREADY_SUBSCRIBED',
      'This shop already has a subscription. Change plan, payment method or cancel from "Manage billing".',
    );

  const customerId = await customerOf(ctx, vendorId);
  const now = ctx.now();
  const base = ctx.config.APP_BASE_URL;
  try {
    const session = await ctx.payments.createSubscriptionCheckout({
      reference: uuidv7(),
      vendorId,
      planId: plan.id,
      planName: plan.name,
      months: input.months,
      amount: price,
      currency: plan.currency,
      customerId,
      successUrl: `${base}/app/billing?paid=1`,
      cancelUrl: `${base}/app/billing`,
      expiresAt: new Date(now.getTime() + CHECKOUT_EXPIRY_MS),
    });
    return { checkout_url: session.url };
  } catch (err) {
    ctx.log.warn({ err: String(err), vendorId }, 'subscription checkout not created');
    throw unavailable('The payment page could not be created. Try again in a few minutes.');
  }
}

/** The Customer Portal for the vendor: payment method, invoices, cancellation at period end. */
export async function startPortal(ctx: Context, vendorId: string) {
  const [c] = await ctx.db
    .select()
    .from(billingCustomers)
    .where(eq(billingCustomers.vendorId, vendorId));
  if (!c)
    throw new AppError('NOT_FOUND', 'There is no billing account yet. Subscribe to a plan first.');
  try {
    return await ctx.payments.createPortalSession({
      customerId: c.stripeCustomerId,
      returnUrl: `${ctx.config.APP_BASE_URL}/app/billing`,
    });
  } catch (err) {
    ctx.log.warn({ err: String(err), vendorId }, 'billing portal session not created');
    throw unavailable('The billing page could not be opened. Try again in a few minutes.');
  }
}

const unavailable = (detail: string) =>
  new AppError('PAYMENT_UNAVAILABLE', detail, { headers: { 'Retry-After': '60' } });

/** The vendor's Stripe Customer: the stored one, or a new one stored now. */
async function customerOf(ctx: Context, vendorId: string): Promise<string> {
  const find = async () =>
    (
      await ctx.db.select().from(billingCustomers).where(eq(billingCustomers.vendorId, vendorId))
    )[0];
  const existing = await find();
  try {
    const { customerId } = await ctx.payments.ensureCustomer({
      vendorId,
      email: (await accountEmailOf(ctx.db, vendorId)) ?? undefined,
      existingId: existing?.stripeCustomerId,
    });
    if (existing) return existing.stripeCustomerId;
    await ctx.db
      .insert(billingCustomers)
      .values({ vendorId, provider: ctx.payments.name, stripeCustomerId: customerId })
      .onConflictDoNothing();
    return (await find())?.stripeCustomerId ?? customerId;
  } catch (err) {
    ctx.log.warn({ err: String(err), vendorId }, 'stripe customer not created');
    throw unavailable('The payment page could not be created. Try again in a few minutes.');
  }
}

/**
 * Is the stored Stripe subscription still billing? A suspended row can belong to a subscription that Stripe still
 * holds (unpaid): buying again would bill twice. Only an ended one lets the vendor start over.
 */
async function stillBilling(ctx: Context, row: SubRow): Promise<boolean> {
  if (row.status !== 'suspended') return true;
  try {
    const snap = await ctx.payments.retrieveSubscription(row.stripeSubscriptionId as string);
    return snap.status !== 'canceled' && snap.status !== 'incomplete_expired';
  } catch (err) {
    ctx.log.warn({ err: String(err), vendor: row.vendorId }, 'subscription lookup failed');
    return false;
  }
}

// ---------------------------------------------------------------------------------------------- mapping

/** The months of a recurring price: a year is 12. */
export function monthsOf(s: Pick<SubscriptionSnapshot, 'interval' | 'intervalCount'>) {
  if (!s.interval) return undefined;
  return (s.intervalCount ?? 1) * (s.interval === 'year' ? 12 : 1);
}

/** The plan and period whose price is `amount` in `currency`, preferring the one the metadata names. */
async function planByPrice(
  db: Database,
  amount: number,
  currency: string,
  prefer: { planId?: string | undefined; months?: number | undefined } = {},
): Promise<{ plan: PlanRow; months: number } | null> {
  const found: { plan: PlanRow; months: number }[] = [];
  for (const plan of await db.select().from(plans)) {
    if (plan.currency !== currency.toUpperCase()) continue;
    for (const [m, p] of Object.entries(plan.periodPrices))
      if (p === amount) found.push({ plan, months: Number(m) });
  }
  return (
    found.find((f) => f.plan.id === prefer.planId && f.months === prefer.months) ?? found[0] ?? null
  );
}

const preferOf = (metadata: Record<string, string>) => ({
  planId: metadata.plan_id,
  months: metadata.months ? Number(metadata.months) : undefined,
});

async function mismatch(
  ctx: Context,
  vendorId: string | null,
  what: string,
  details: Record<string, unknown>,
): Promise<'mismatch'> {
  ctx.log.error({ vendorId, ...details }, `${what} does not match a plan price: refused`);
  await audit(ctx.db, {
    actor: 'system',
    action: 'subscription.billing_mismatch',
    target: vendorId ?? 'unknown',
    details: { what, ...details },
  });
  return 'mismatch';
}

/** Which vendor a Stripe subscription or invoice belongs to: our rows first, then the metadata Selly set. */
async function vendorOf(
  ctx: Context,
  ref: {
    subscriptionId?: string | undefined;
    customerId?: string | undefined;
    metadata: Record<string, string>;
  },
): Promise<string | null> {
  if (ref.subscriptionId) {
    const [r] = await ctx.db
      .select({ vendorId: subscriptions.vendorId })
      .from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, ref.subscriptionId));
    if (r) return r.vendorId;
  }
  if (ref.customerId) {
    const [c] = await ctx.db
      .select({ vendorId: billingCustomers.vendorId })
      .from(billingCustomers)
      .where(eq(billingCustomers.stripeCustomerId, ref.customerId));
    if (c) return c.vendorId;
  }
  const id = ref.metadata.vendor_id;
  if (id && isUuid(id)) {
    const [v] = await ctx.db.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, id));
    if (v) return v.id;
  }
  return null;
}

const rowOf = async (db: Database, vendorId: string) =>
  (await db.select().from(subscriptions).where(eq(subscriptions.vendorId, vendorId)))[0];

interface Apply {
  vendorId: string;
  stripeSubscriptionId: string;
  customerId?: string | undefined;
  planId: string;
  months: number;
  status: OurStatus;
  /** A new paid period. Kept only when it does not shorten the current one, unless `force`. */
  period?: { start: Date; end: Date; force?: boolean } | undefined;
  graceEndsAt?: Date | null | undefined;
  cancelAtPeriodEnd?: boolean | undefined;
  reason: string;
}

/** Writes the subscription row and tells the dashboard and the agent. The caller's transaction. */
async function apply(ctx: Context, tx: Database, now: Date, a: Apply): Promise<SubRow> {
  const [row] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.vendorId, a.vendorId))
    .for('update');
  const common = {
    planId: a.planId,
    status: a.status,
    stripeSubscriptionId: a.stripeSubscriptionId,
    billingMonths: a.months,
    // The free trial is over once a paid subscription exists.
    trialEndsAt: null,
    updatedAt: now,
  };
  let saved: SubRow | undefined;
  if (!row) {
    const start = a.period?.start ?? now;
    [saved] = await tx
      .insert(subscriptions)
      .values({
        vendorId: a.vendorId,
        ...common,
        currentPeriodStart: start,
        currentPeriodEnd: a.period?.end ?? addMonths(start, a.months),
        graceEndsAt: a.graceEndsAt ?? null,
        cancelAtPeriodEnd: a.cancelAtPeriodEnd ?? false,
        createdAt: now,
      })
      .returning();
  } else {
    const replaces = row.stripeSubscriptionId !== a.stripeSubscriptionId;
    const moves =
      a.period &&
      (a.period.force || replaces || a.period.end.getTime() >= row.currentPeriodEnd.getTime());
    [saved] = await tx
      .update(subscriptions)
      .set({
        ...common,
        ...(moves && a.period
          ? { currentPeriodStart: a.period.start, currentPeriodEnd: a.period.end }
          : {}),
        graceEndsAt: a.graceEndsAt ?? null,
        ...(a.cancelAtPeriodEnd === undefined ? {} : { cancelAtPeriodEnd: a.cancelAtPeriodEnd }),
      })
      .where(eq(subscriptions.id, row.id))
      .returning();
  }
  const s = saved as SubRow;
  if (a.customerId) {
    await tx
      .insert(billingCustomers)
      .values({ vendorId: a.vendorId, provider: ctx.payments.name, stripeCustomerId: a.customerId })
      .onConflictDoNothing();
  }
  // The same state written again (a repeated event, the reconciler looking twice): nothing to tell.
  if (
    row &&
    row.status === s.status &&
    row.planId === s.planId &&
    row.stripeSubscriptionId === s.stripeSubscriptionId &&
    row.currentPeriodEnd.getTime() === s.currentPeriodEnd.getTime() &&
    row.cancelAtPeriodEnd === s.cancelAtPeriodEnd
  )
    return s;
  await audit(tx, {
    actor: 'system',
    action: `subscription.${a.reason}`,
    target: a.vendorId,
    details: { plan_id: a.planId, months: a.months, status: a.status, from: row?.status ?? null },
  });
  await announce(tx, s, now, { reason: a.reason });
  return s;
}

// ---------------------------------------------------------------------------------------------- webhooks

type SessionObject = {
  id?: string;
  mode?: string;
  customer?: string | { id?: string } | null;
  subscription?: string | { id?: string } | null;
  client_reference_id?: string | null;
  metadata?: Record<string, string> | null;
};

const idOf = (v: string | { id?: string } | null | undefined) =>
  typeof v === 'string' ? v : v?.id;

/** Is this checkout.session.completed one of a Selly plan subscription? */
export const isSubscriptionSession = (s: SessionObject) =>
  s.mode === 'subscription' || s.metadata?.kind === 'subscription';

/** checkout.session.completed, mode subscription: the vendor's subscription exists on Stripe. Read it and mirror it. */
export async function handleCheckoutCompleted(
  ctx: Context,
  s: SessionObject,
): Promise<BillingResult> {
  const subscriptionId = idOf(s.subscription);
  if (!subscriptionId) return 'ignored';
  const metadata = s.metadata ?? {};
  const vendorId = await vendorOf(ctx, {
    subscriptionId,
    customerId: idOf(s.customer),
    metadata: { vendor_id: metadata.vendor_id ?? s.client_reference_id ?? '' },
  });
  if (!vendorId) {
    ctx.log.warn(
      { session: s.id },
      'Stripe started a subscription for a vendor core does not know',
    );
    return 'unknown';
  }
  const snap = await ctx.payments.retrieveSubscription(subscriptionId);
  return syncSubscription(ctx, snap, { vendorId, customerId: idOf(s.customer), reason: 'started' });
}

/** invoice.paid: a period of the plan is paid. */
export async function handleInvoicePaid(
  ctx: Context,
  inv: InvoiceSnapshot,
): Promise<BillingResult> {
  if (!inv.subscriptionId) return 'ignored'; // not an invoice of a subscription
  if (inv.subtotal === 0 && inv.amountPaid === 0) return 'ignored'; // nothing was billed
  const vendorId = await vendorOf(ctx, { ...inv, subscriptionId: inv.subscriptionId });
  if (!vendorId) {
    ctx.log.warn({ invoice: inv.id }, 'Stripe paid an invoice for a vendor core does not know');
    return 'unknown';
  }
  const match = await planByPrice(ctx.db, inv.subtotal, inv.currency, preferOf(inv.metadata));
  if (!match)
    return mismatch(ctx, vendorId, 'invoice', {
      invoice: inv.id,
      subtotal: inv.subtotal,
      currency: inv.currency,
    });
  const now = ctx.now();
  const start = inv.periodStart ?? inv.paidAt ?? now;
  const end =
    inv.periodEnd && inv.periodEnd > start ? inv.periodEnd : addMonths(start, match.months);

  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(si)
      .values({
        vendorId,
        provider: ctx.payments.name,
        stripeInvoiceId: inv.id,
        planId: match.plan.id,
        months: match.months,
        status: 'paid',
        subtotal: inv.subtotal,
        amount: inv.amountPaid,
        currency: match.plan.currency,
        hostedInvoiceUrl: inv.hostedInvoiceUrl ?? null,
        invoicePdf: inv.invoicePdf ?? null,
        periodStart: start,
        periodEnd: end,
        paidAt: inv.paidAt ?? now,
        createdAt: inv.createdAt ?? now,
      })
      // A failed invoice that Stripe finally collected becomes a paid one. A paid one is not touched again.
      .onConflictDoUpdate({
        target: si.stripeInvoiceId,
        set: {
          status: 'paid',
          amount: inv.amountPaid,
          hostedInvoiceUrl: inv.hostedInvoiceUrl ?? null,
          invoicePdf: inv.invoicePdf ?? null,
          periodStart: start,
          periodEnd: end,
          paidAt: inv.paidAt ?? now,
        },
        setWhere: eq(si.status, 'failed'),
      })
      .returning({ id: si.id });
    if (!row) return 'duplicate';

    const saved = await apply(ctx, tx, now, {
      vendorId,
      stripeSubscriptionId: inv.subscriptionId as string,
      customerId: inv.customerId,
      planId: match.plan.id,
      months: match.months,
      status: 'active',
      period: { start, end },
      reason: 'paid',
    });
    await tx.update(si).set({ subscriptionId: saved.id }).where(eq(si.id, row.id));
    return 'applied';
  });
}

/** invoice.payment_failed: the card was declined. Stripe retries; the vendor is in grace until it works or ends. */
export async function handleInvoiceFailed(
  ctx: Context,
  inv: InvoiceSnapshot,
): Promise<BillingResult> {
  if (!inv.subscriptionId) return 'ignored';
  const vendorId = await vendorOf(ctx, { ...inv, subscriptionId: inv.subscriptionId });
  if (!vendorId) return 'unknown';
  const match = await planByPrice(ctx.db, inv.subtotal, inv.currency, preferOf(inv.metadata));
  if (!match)
    return mismatch(ctx, vendorId, 'invoice', {
      invoice: inv.id,
      subtotal: inv.subtotal,
      currency: inv.currency,
    });
  const now = ctx.now();

  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(si)
      .values({
        vendorId,
        provider: ctx.payments.name,
        stripeInvoiceId: inv.id,
        planId: match.plan.id,
        months: match.months,
        status: 'failed',
        subtotal: inv.subtotal,
        amount: inv.amountDue,
        currency: match.plan.currency,
        hostedInvoiceUrl: inv.hostedInvoiceUrl ?? null,
        invoicePdf: inv.invoicePdf ?? null,
        periodStart: inv.periodStart ?? null,
        periodEnd: inv.periodEnd ?? null,
        createdAt: inv.createdAt ?? now,
      })
      .onConflictDoNothing()
      .returning({ id: si.id });
    const sub = await rowOf(tx, vendorId);
    // Only a subscription that was serving goes to grace. A retry that fails again changes nothing more.
    if (!sub || sub.status === 'suspended' || sub.stripeSubscriptionId !== inv.subscriptionId)
      return row ? 'applied' : 'duplicate';
    // The paid period ends where the unpaid one starts: the grace days count from there.
    const paidUntil = new Date(
      Math.min(sub.currentPeriodEnd.getTime(), (inv.periodStart ?? sub.currentPeriodEnd).getTime()),
    );
    await apply(ctx, tx, now, {
      vendorId,
      stripeSubscriptionId: inv.subscriptionId as string,
      planId: sub.planId,
      months: sub.billingMonths ?? match.months,
      status: 'grace',
      period: { start: sub.currentPeriodStart, end: paidUntil, force: true },
      graceEndsAt:
        sub.status === 'grace' && sub.graceEndsAt
          ? sub.graceEndsAt
          : new Date(paidUntil.getTime() + GRACE_DAYS * DAY_MS),
      reason: 'payment_failed',
    });
    return 'applied';
  });
}

/** customer.subscription.updated and .deleted. */
export async function handleSubscriptionEvent(
  ctx: Context,
  snap: SubscriptionSnapshot,
  deleted: boolean,
): Promise<BillingResult> {
  const vendorId = await vendorOf(ctx, {
    subscriptionId: snap.id,
    customerId: snap.customerId,
    metadata: snap.metadata,
  });
  if (!vendorId) {
    ctx.log.warn({ subscription: snap.id }, 'Stripe changed a subscription of an unknown vendor');
    return 'unknown';
  }
  return syncSubscription(ctx, deleted ? { ...snap, status: 'canceled' } : snap, {
    vendorId,
    customerId: snap.customerId,
    reason: deleted ? 'ended' : 'updated',
  });
}

/**
 * Mirrors a Stripe subscription into the vendor's row. Used by the events above and by the reconciler.
 * active: paid, with the period Stripe holds. past_due: grace, the paid period is not extended. canceled, unpaid and
 * paused: suspended.
 */
export async function syncSubscription(
  ctx: Context,
  snap: SubscriptionSnapshot,
  o: { vendorId: string; customerId?: string | undefined; reason: string },
): Promise<BillingResult> {
  if (snap.status === 'incomplete' || snap.status === 'incomplete_expired') return 'ignored';
  const now = ctx.now();
  const row = await rowOf(ctx.db, o.vendorId);
  // A second subscription next to a running one is not allowed to take over the row: it is reported, not applied.
  if (
    row?.stripeSubscriptionId &&
    row.stripeSubscriptionId !== snap.id &&
    row.status !== 'suspended'
  ) {
    ctx.log.warn(
      { vendor: o.vendorId, running: row.stripeSubscriptionId, other: snap.id },
      'a second Stripe subscription exists for this vendor: ignored, cancel one of them',
    );
    return 'ignored';
  }

  const suspended =
    snap.status === 'canceled' || snap.status === 'unpaid' || snap.status === 'paused';
  let plan: { id: string; months: number } | undefined;
  if (suspended && row?.stripeSubscriptionId === snap.id) {
    plan = { id: row.planId, months: row.billingMonths ?? 1 };
  } else {
    const months = monthsOf(snap);
    const match =
      snap.amount !== undefined && snap.currency
        ? await planByPrice(ctx.db, snap.amount, snap.currency, preferOf(snap.metadata))
        : null;
    if (!match || (months !== undefined && match.months !== months))
      return mismatch(ctx, o.vendorId, 'subscription', {
        subscription: snap.id,
        amount: snap.amount,
        currency: snap.currency,
        interval: snap.interval,
        interval_count: snap.intervalCount,
      });
    plan = { id: match.plan.id, months: match.months };
  }

  const base = {
    vendorId: o.vendorId,
    stripeSubscriptionId: snap.id,
    customerId: o.customerId,
    planId: plan.id,
    months: plan.months,
    reason: o.reason,
  };
  const period =
    snap.currentPeriodStart && snap.currentPeriodEnd
      ? { start: snap.currentPeriodStart, end: snap.currentPeriodEnd }
      : undefined;

  await ctx.db.transaction(async (tx) => {
    if (snap.status === 'active' || snap.status === 'trialing') {
      await apply(ctx, tx, now, {
        ...base,
        status: 'active',
        period,
        cancelAtPeriodEnd: snap.cancelAtPeriodEnd,
      });
    } else if (snap.status === 'past_due') {
      // The paid period is the one core has. Stripe's period already moved on to the unpaid one.
      const end = row?.currentPeriodEnd ?? period?.start ?? now;
      await apply(ctx, tx, now, {
        ...base,
        status: 'grace',
        period: { start: row?.currentPeriodStart ?? period?.start ?? now, end, force: !row },
        graceEndsAt:
          row?.status === 'grace' && row.graceEndsAt
            ? row.graceEndsAt
            : new Date(end.getTime() + GRACE_DAYS * DAY_MS),
        cancelAtPeriodEnd: snap.cancelAtPeriodEnd,
      });
    } else {
      const end = row?.currentPeriodEnd ?? snap.currentPeriodEnd ?? now;
      await apply(ctx, tx, now, {
        ...base,
        status: 'suspended',
        period: row ? undefined : { start: snap.currentPeriodStart ?? now, end },
        graceEndsAt: new Date(Math.min(end.getTime(), now.getTime()) + GRACE_DAYS * DAY_MS),
        cancelAtPeriodEnd: false,
      });
    }
  });
  return 'applied';
}

// ---------------------------------------------------------------------------------------------- reconciler

/**
 * Heals a missed webhook: a Stripe subscription whose period ended in the last day (and that nothing has written to
 * for 30 minutes) is read from Stripe and mirrored. The renewal, a failed payment or an end shows up the same way
 * as through the events.
 */
export async function reconcileSubscriptions(
  ctx: Context,
  log?: { warn: (o: object, m: string) => void },
) {
  const now = ctx.now();
  const due = await ctx.db
    .select()
    .from(subscriptions)
    .where(
      and(
        isNotNull(subscriptions.stripeSubscriptionId),
        lt(subscriptions.currentPeriodEnd, now),
        gt(subscriptions.currentPeriodEnd, new Date(now.getTime() - DAY_MS)),
        lt(subscriptions.updatedAt, new Date(now.getTime() - RECONCILE_QUIET_MS)),
      ),
    )
    .limit(200);
  let healed = 0;
  for (const sub of due) {
    try {
      const snap = await ctx.payments.retrieveSubscription(sub.stripeSubscriptionId as string);
      const before = `${sub.status}|${sub.currentPeriodEnd.getTime()}|${sub.cancelAtPeriodEnd}`;
      const r = await syncSubscription(ctx, snap, {
        vendorId: sub.vendorId,
        customerId: snap.customerId,
        reason: 'reconciled',
      });
      const after = await rowOf(ctx.db, sub.vendorId);
      if (
        r === 'applied' &&
        after &&
        `${after.status}|${after.currentPeriodEnd.getTime()}|${after.cancelAtPeriodEnd}` !== before
      )
        healed++;
    } catch (err) {
      log?.warn({ err: String(err), vendor: sub.vendorId }, 'subscription refresh failed');
    }
  }
  return { checked: due.length, healed };
}
