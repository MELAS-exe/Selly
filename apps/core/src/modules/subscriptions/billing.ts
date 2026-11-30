// Paying for Selly (architecture.md section 3.7): the free trial, the views of a vendor's subscription and its invoices,
// and the status job (grace, suspension, reminders). The paid plans are Stripe Billing subscriptions: Checkout, the
// webhooks and the reconciler that keep them in step live in stripe-billing.ts.
//
// A subscription row holds the plan in force, the paid period and, for a paid plan, the Stripe subscription id.
// Stripe decides when a period is paid; core mirrors it from invoice.paid and the customer.subscription.* events.
import { core } from '@selly/db';
import { and, desc, eq, inArray, lt, or } from '@selly/db/orm';
import type { Context, Database } from '../../context';
import { AppError } from '../../errors';
import { addMonths, decodeCursor, encodeCursor, iso, money } from '../../util';
import { isUuid, vendorSettings } from '../catalog/store';
import { notifyVendor } from '../events/notifications';
import { audit, publishEvent } from '../events/outbox';
import {
  currentSubscription,
  type EffectiveSubscription,
  GRACE_DAYS,
  limitsOf,
  monthStart,
  productCount,
  stateOf,
  usageThisMonth,
} from './service';

const {
  subscriptions,
  subscriptionInvoices: si,
  plans,
  trialClaims,
  vendorAccounts,
  vendors,
} = core;
type PlanRow = typeof plans.$inferSelect;
type SubRow = typeof subscriptions.$inferSelect;
type InvoiceRow = typeof si.$inferSelect;

export const TRIAL_DAYS = 14;
export const TRIAL_PLAN = 'pro';
/** How long a subscription Checkout Session stays payable. Stripe's minimum is 30 minutes. */
export const CHECKOUT_EXPIRY_MS = 60 * 60_000;
const REMINDER_DAYS = [1, 3, 7];
const DAY_MS = 86_400_000;

export { addMonths };

// ---------------------------------------------------------------------------------------------- views

export function planView(p: PlanRow) {
  return {
    id: p.id,
    name: p.name,
    monthly_price: money(p.monthlyPrice, p.currency),
    periods: Object.entries(p.periodPrices)
      .map(([months, price]) => ({
        months: Number(months),
        price: money(price, p.currency),
        discount_pct: Math.round((1 - price / (p.monthlyPrice * Number(months))) * 100),
      }))
      .sort((a, b) => a.months - b.months),
    limits: p.limits,
  };
}

export async function findPlan(db: Database, id: string): Promise<PlanRow> {
  const [p] = await db
    .select()
    .from(plans)
    .where(and(eq(plans.id, id), eq(plans.active, true)));
  if (!p)
    throw new AppError('VALIDATION_FAILED', `No plan "${id}".`, {
      errors: [{ field: 'plan_id', message: 'Unknown plan' }],
    });
  return p;
}

/** What the vendor may do now (api.json getSubscription). */
function actionsFor(sub: EffectiveSubscription | null, trialAvailable: boolean) {
  const out: ('start_trial' | 'subscribe' | 'manage')[] = [];
  if (!sub) {
    if (trialAvailable) out.push('start_trial');
    out.push('subscribe');
    return out;
  }
  // A Stripe subscription is changed, paid and cancelled in the Customer Portal. Only once it has ended (or the
  // vendor never paid) a new one is bought.
  if (sub.row.stripeSubscriptionId) {
    out.push('manage');
    if (sub.status === 'suspended') out.push('subscribe');
  } else {
    out.push('subscribe');
  }
  return out;
}

/** One trial per account email, whatever shop it opens. */
const trialClaimKey = (email: string) => `email:${email.toLowerCase()}`;

export async function accountEmailOf(db: Database, vendorId: string): Promise<string | null> {
  const [a] = await db
    .select({ email: vendorAccounts.email })
    .from(vendorAccounts)
    .where(eq(vendorAccounts.vendorId, vendorId));
  return a?.email ?? null;
}

async function trialAvailable(ctx: Context, vendorId: string): Promise<boolean> {
  const email = await accountEmailOf(ctx.db, vendorId);
  const claims = await ctx.db
    .select({ key: trialClaims.claimKey })
    .from(trialClaims)
    .where(
      email
        ? or(eq(trialClaims.vendorId, vendorId), eq(trialClaims.claimKey, trialClaimKey(email)))
        : eq(trialClaims.vendorId, vendorId),
    )
    .limit(1);
  return claims.length === 0;
}

export async function subscriptionView(ctx: Context, vendorId: string) {
  const now = ctx.now();
  const sub = await currentSubscription(ctx, vendorId);
  const [usage, products, plan, canTrial] = await Promise.all([
    usageThisMonth(ctx.db, vendorId, now),
    productCount(ctx.db, vendorId),
    sub ? findPlan(ctx.db, sub.planId).catch(() => null) : null,
    sub ? false : trialAvailable(ctx, vendorId),
  ]);
  const limits = sub?.limits ?? limitsOf(undefined);
  const month = monthStart(now).slice(0, 7);
  const used = (u: number, limit: number) => ({
    used: u,
    limit,
    remaining: Math.max(limit - u, 0),
  });
  return {
    subscription: sub
      ? {
          plan_id: sub.planId,
          status: sub.status,
          trial: sub.inTrial,
          managed: !!sub.row.stripeSubscriptionId,
          billing_months: sub.row.billingMonths,
          cancel_at_period_end: sub.row.cancelAtPeriodEnd,
          current_period_start: iso(sub.periodStart) as string,
          current_period_end: iso(sub.periodEnd) as string,
          grace_ends_at:
            sub.status === 'grace' || sub.status === 'suspended' ? iso(sub.graceEndsAt) : null,
        }
      : null,
    plan: plan ? planView(plan) : null,
    usage: {
      products: used(products, limits.products),
      agent_turns: { ...used(usage.agent_turns, limits.agent_turns_per_month), month },
      drafts: { ...used(usage.drafts, limits.drafts_per_month), month },
    },
    actions: actionsFor(sub, canTrial),
  };
}

/** One invoice of the vendor's subscription, with Stripe's hosted page and PDF. */
export function invoiceView(p: InvoiceRow) {
  return {
    id: p.id,
    status: p.status,
    plan_id: p.planId,
    months: p.months,
    list_price: money(p.subtotal, p.currency),
    amount: money(p.amount, p.currency),
    created_at: iso(p.createdAt) as string,
    covers: {
      from: iso(p.periodStart ?? p.createdAt) as string,
      to: iso(p.periodEnd ?? p.createdAt) as string,
    },
    paid_at: iso(p.paidAt),
    invoice_url: p.hostedInvoiceUrl,
    invoice_pdf: p.invoicePdf,
  };
}

export async function findPayment(ctx: Context, vendorId: string, id: string) {
  if (!isUuid(id)) throw new AppError('NOT_FOUND', 'No such payment.');
  const [p] = await ctx.db
    .select()
    .from(si)
    .where(and(eq(si.id, id), eq(si.vendorId, vendorId)));
  if (!p) throw new AppError('NOT_FOUND', 'No such payment.');
  return invoiceView(p);
}

export async function listPayments(
  ctx: Context,
  vendorId: string,
  q: { cursor?: string | undefined; limit: number },
) {
  const conds = [eq(si.vendorId, vendorId)];
  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    conds.push(
      or(lt(si.createdAt, c.at), and(eq(si.createdAt, c.at), lt(si.id, c.id))) as ReturnType<
        typeof eq
      >,
    );
  }
  const rows = await ctx.db
    .select()
    .from(si)
    .where(and(...conds))
    .orderBy(desc(si.createdAt), desc(si.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  return {
    data: page.map((p) => invoiceView(p)),
    next_cursor: rows.length > q.limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}
// ---------------------------------------------------------------------------------------------- trial

/**
 * A 14-day Pro trial, started when the shop is created. One trial per account email: the claim is written with the
 * subscription, and a second shop of the same account is refused.
 */
export async function startTrial(ctx: Context, vendorId: string, planId: string) {
  if (planId !== TRIAL_PLAN)
    throw new AppError('VALIDATION_FAILED', `The trial is on the ${TRIAL_PLAN} plan.`, {
      errors: [{ field: 'plan_id', message: `Must be ${TRIAL_PLAN}` }],
    });
  const email = await accountEmailOf(ctx.db, vendorId);

  const now = ctx.now();
  const end = new Date(now.getTime() + TRIAL_DAYS * DAY_MS);
  const used = (claim: 'email' | 'subscription') =>
    new AppError('TRIAL_ALREADY_USED', 'A trial was already used by this account.', {
      errors: [{ claim }],
    });

  await ctx.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(eq(subscriptions.vendorId, vendorId));
    if (existing) throw used('subscription');

    if (email) {
      const ok = await tx
        .insert(trialClaims)
        .values({ claimKey: trialClaimKey(email), vendorId, claimedAt: now })
        .onConflictDoNothing()
        .returning({ key: trialClaims.claimKey });
      if (ok.length === 0) throw used('email');
    }
    const [sub] = await tx
      .insert(subscriptions)
      .values({
        vendorId,
        planId: TRIAL_PLAN,
        status: 'trialing',
        currentPeriodStart: now,
        currentPeriodEnd: end,
        trialEndsAt: end,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (!sub) throw used('subscription');
    await audit(tx, {
      actor: `vendor:${vendorId}`,
      action: 'subscription.trial_started',
      target: vendorId,
    });
    await announce(tx, sub, now, { reason: 'trial_started' });
  });
  return subscriptionView(ctx, vendorId);
}

// ---------------------------------------------------------------------------------------------- announcements

/** Tells the dashboard (subscription.updated) and the agent (entitlements.changed), in the caller's transaction. */
export async function announce(
  tx: Database,
  sub: SubRow,
  now: Date,
  extra: Record<string, unknown>,
  dedupe?: { key: string; windowMs: number },
): Promise<boolean> {
  const st = stateOf(sub, now);
  const sent = await notifyVendor(tx, {
    vendorId: sub.vendorId,
    type: 'subscription.updated',
    data: {
      status: st.status,
      plan_id: st.planId,
      cancel_at_period_end: sub.cancelAtPeriodEnd,
      current_period_end: iso(sub.currentPeriodEnd),
      ...extra,
    },
    now,
    ...(dedupe ? { dedupeKey: dedupe.key, dedupeWindowMs: dedupe.windowMs } : {}),
  });
  if (extra.reason === 'reminder') return sent;
  const [v] = await tx.select().from(vendors).where(eq(vendors.id, sub.vendorId));
  await publishEvent(tx, {
    type: 'entitlements.changed',
    vendorId: sub.vendorId,
    key: sub.vendorId,
    data: {
      plan_id: st.planId,
      subscription_status: st.status,
      agent_enabled:
        st.status !== 'suspended' && !!v && v.status === 'active' && vendorSettings(v).agentEnabled,
    },
    now,
  });
  return sent;
}

// ---------------------------------------------------------------------------------------------- status job

/**
 * Persists what reads already compute: trial or period ended (grace), grace ended (suspended). Each change is a
 * conditional update, so a webhook landing at the same moment wins. Also sends the renewal reminders 7, 3 and 1 days
 * before the end, once each: for a trial, and for a paid plan that will not renew (cancelled at period end).
 */
export async function runSubscriptionJob(ctx: Context) {
  const now = ctx.now();
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(inArray(subscriptions.status, ['trialing', 'active', 'grace']));
  let changed = 0;
  let reminded = 0;
  for (const sub of rows) {
    const st = stateOf(sub, now);
    const set: Partial<SubRow> = {};
    if (st.status !== sub.status) {
      set.status = st.status;
      set.graceEndsAt = st.status === 'grace' || st.status === 'suspended' ? st.graceEndsAt : null;
    }
    if (Object.keys(set).length > 0) {
      const done = await ctx.db.transaction(async (tx) => {
        const [saved] = await tx
          .update(subscriptions)
          .set({ ...set, updatedAt: now })
          .where(and(eq(subscriptions.id, sub.id), eq(subscriptions.updatedAt, sub.updatedAt)))
          .returning();
        if (!saved) return false;
        await audit(tx, {
          actor: 'system',
          action: `subscription.${set.status}`,
          target: sub.vendorId,
          details: { from: sub.status },
        });
        await announce(tx, saved, now, { reason: 'status' });
        return true;
      });
      if (done) changed++;
    }

    const renews = !!sub.stripeSubscriptionId && !sub.cancelAtPeriodEnd;
    if ((st.status === 'trialing' || st.status === 'active') && !renews) {
      const left = sub.currentPeriodEnd.getTime() - now.getTime();
      const days = REMINDER_DAYS.find((d) => left <= d * DAY_MS);
      if (days !== undefined && left > 0) {
        const sent = await ctx.db.transaction((tx) =>
          announce(
            tx,
            sub,
            now,
            { reason: 'reminder', days_left: days },
            { key: `reminder:${iso(sub.currentPeriodEnd)}:${days}`, windowMs: 40 * DAY_MS },
          ),
        );
        if (sent) reminded++;
      }
    }
  }
  return { checked: rows.length, changed, reminded };
}

export { GRACE_DAYS };
