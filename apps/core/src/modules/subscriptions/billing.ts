// Paying for Selly (architecture.md section 3.7): the free trial, subscription payments on Stripe Checkout (platform
// account), the period rules applied when a payment settles, and the status job (grace, suspension, reminders).
//
// A subscription row holds the plan in force, the paid period, and at most one plan booked to start later
// (next_plan_id at next_plan_at): the plan bought during the trial, or a lower plan bought in the last 7 days.
// While a plan is booked, only that plan can be bought again; other changes wait until it starts.
import { core } from '@selly/db';
import { and, desc, eq, gt, inArray, isNotNull, lt, or } from '@selly/db/orm';
import { uuidv7 } from 'uuidv7';
import type { Context, Database } from '../../context';
import { AppError } from '../../errors';
import { decodeCursor, encodeCursor, iso, money } from '../../util';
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
  type SubscriptionStatus,
  stateOf,
  usageThisMonth,
} from './service';

const {
  subscriptions,
  subscriptionPayments: sp,
  plans,
  trialClaims,
  vendorAccounts,
  vendors,
} = core;
type PlanRow = typeof plans.$inferSelect;
type SubRow = typeof subscriptions.$inferSelect;
type PaymentRow = typeof sp.$inferSelect;

export const TRIAL_DAYS = 14;
export const TRIAL_PLAN = 'pro';
/** How long a subscription Checkout Session stays payable. Stripe's minimum is 30 minutes. */
export const CHECKOUT_EXPIRY_MS = 60 * 60_000;
export const DOWNGRADE_WINDOW_DAYS = 7;
const REMINDER_DAYS = [1, 3, 7];
const DAY_MS = 86_400_000;
/** A payment whose session cannot be looked up stays open this long past its expiry. */
const UNREACHABLE_PROVIDER_GRACE_MS = 30 * 60_000;

const RANK: Record<string, number> = { starter: 1, pro: 2, business: 3 };
const rank = (planId: string) => RANK[planId] ?? 0;

/** Calendar months, clamped: 31 January plus one month is 28 (or 29) February. */
export function addMonths(d: Date, months: number): Date {
  const day = d.getUTCDate();
  const x = new Date(d);
  x.setUTCDate(1);
  x.setUTCMonth(x.getUTCMonth() + months);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, last));
  return x;
}

const maxDate = (a: Date, b: Date) => (a > b ? a : b);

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

async function findPlan(db: Database, id: string): Promise<PlanRow> {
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
function actionsFor(sub: EffectiveSubscription | null, trialAvailable: boolean, now: Date) {
  const out: ('start_trial' | 'renew' | 'upgrade' | 'downgrade' | 'resume')[] = [];
  if (!sub) {
    if (trialAvailable) out.push('start_trial');
    out.push('renew');
    return out;
  }
  out.push(sub.status === 'suspended' ? 'resume' : 'renew');
  if (sub.next) return out; // a booked plan: only renewing it until it starts
  if (rank(sub.planId) < rank('business')) out.push('upgrade');
  const lapsed = sub.status === 'grace' || sub.status === 'suspended';
  const unpaidTrial = sub.row.status === 'trialing' && sub.inTrial;
  const lastDays = sub.periodEnd.getTime() - now.getTime() <= DOWNGRADE_WINDOW_DAYS * DAY_MS;
  if (rank(sub.planId) > rank('starter') && (lapsed || unpaidTrial || lastDays))
    out.push('downgrade');
  return out;
}

/** One trial per account email, whatever shop it opens. */
const trialClaimKey = (email: string) => `email:${email.toLowerCase()}`;

async function accountEmailOf(db: Database, vendorId: string): Promise<string | null> {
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
          next_plan_id: sub.next?.planId ?? null,
          status: sub.status,
          trial: sub.inTrial,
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
    actions: actionsFor(sub, canTrial, now),
  };
}

export function paymentView(p: PaymentRow, now: Date) {
  const payable = p.status === 'pending' && p.expiresAt > now;
  return {
    id: p.id,
    status: p.status,
    plan_id: p.planId,
    months: p.months,
    list_price: money(p.listPrice, p.currency),
    credit: money(p.credit, p.currency),
    amount: money(p.amount, p.currency),
    checkout_url: payable ? p.checkoutUrl : null,
    expires_at: iso(p.expiresAt) as string,
    created_at: iso(p.createdAt) as string,
    covers: {
      from: iso(p.periodStart ?? p.createdAt) as string,
      to: iso(p.periodEnd ?? p.createdAt) as string,
    },
    paid_at: iso(p.paidAt),
  };
}

export async function findPayment(ctx: Context, vendorId: string, id: string) {
  if (!isUuid(id)) throw new AppError('NOT_FOUND', 'No such payment.');
  const [p] = await ctx.db
    .select()
    .from(sp)
    .where(and(eq(sp.id, id), eq(sp.vendorId, vendorId)));
  if (!p) throw new AppError('NOT_FOUND', 'No such payment.');
  return paymentView(p, ctx.now());
}

export async function listPayments(
  ctx: Context,
  vendorId: string,
  q: { cursor?: string | undefined; limit: number },
) {
  const conds = [eq(sp.vendorId, vendorId)];
  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    conds.push(
      or(lt(sp.createdAt, c.at), and(eq(sp.createdAt, c.at), lt(sp.id, c.id))) as ReturnType<
        typeof eq
      >,
    );
  }
  const rows = await ctx.db
    .select()
    .from(sp)
    .where(and(...conds))
    .orderBy(desc(sp.createdAt), desc(sp.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  const now = ctx.now();
  return {
    data: page.map((p) => paymentView(p, now)),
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
// ---------------------------------------------------------------------------------------------- payments

interface Priced {
  listPrice: number;
  credit: number;
  amount: number;
  from: Date;
  to: Date;
}

/** A lower plan must fit what the shop already has (architecture.md section 3.7). */
async function checkFits(ctx: Context, vendorId: string, plan: PlanRow) {
  const limit = limitsOf(plan).products;
  const n = await productCount(ctx.db, vendorId);
  if (n > limit)
    throw new AppError(
      'PLAN_LIMIT_REACHED',
      `The ${plan.name} plan allows ${limit} products and the shop has ${n}. Archive some first.`,
      { errors: [{ limit: 'products', used: n, allowed: limit }] },
    );
}

/** Prices a purchase and works out the period it will cover, or refuses it (the rules of section 3.7). */
export async function pricePurchase(
  ctx: Context,
  vendorId: string,
  plan: PlanRow,
  months: number,
  sub: EffectiveSubscription | null,
): Promise<Priced> {
  const list = plan.periodPrices[String(months)];
  if (!list)
    throw new AppError('VALIDATION_FAILED', 'months must be 1, 3 or 12.', {
      errors: [{ field: 'months', message: 'Not allowed' }],
    });
  const now = ctx.now();
  const priced = (from: Date, credit = 0): Priced => {
    if (list - credit <= 0)
      throw new AppError(
        'VALIDATION_FAILED',
        'Your remaining time already covers this purchase. Choose a longer period.',
        { errors: [{ field: 'months', message: 'Covered by the credit' }] },
      );
    return {
      listPrice: list,
      credit,
      amount: list - credit,
      from,
      to: addMonths(from, months),
    };
  };

  // Never subscribed, or lapsed: any plan, starting now.
  if (!sub || sub.status === 'grace' || sub.status === 'suspended') {
    if (sub && rank(plan.id) < rank(sub.planId)) await checkFits(ctx, vendorId, plan);
    return priced(now);
  }
  // On the trial and not paid yet: any plan, starting when the trial ends.
  if (sub.row.status === 'trialing' && sub.inTrial && sub.trialEndsAt) {
    if (rank(plan.id) < rank(sub.planId)) await checkFits(ctx, vendorId, plan);
    return priced(sub.trialEndsAt);
  }

  const tail = sub.next?.planId ?? sub.planId;
  if (sub.next && plan.id !== tail)
    throw new AppError(
      'VALIDATION_FAILED',
      `The ${tail} plan is booked from ${iso(sub.next.at)}. Buy it again to extend it, or change plan once it starts.`,
      { errors: [{ field: 'plan_id', message: `Must be ${tail} until ${iso(sub.next.at)}` }] },
    );
  if (plan.id === tail) return priced(maxDate(now, sub.periodEnd));

  if (rank(plan.id) > rank(sub.planId)) {
    // Upgrade now. The unused paid time of the current plan is credited; free trial days are not.
    const [current] = await ctx.db.select().from(plans).where(eq(plans.id, sub.planId));
    const paidFrom = sub.trialEndsAt ? maxDate(now, sub.trialEndsAt) : now;
    const days = Math.max(0, Math.floor((sub.periodEnd.getTime() - paidFrom.getTime()) / DAY_MS));
    const credit = Math.floor(((current?.monthlyPrice ?? 0) * days) / 30);
    return priced(now, credit);
  }

  // A lower plan: only in the last 7 days, from the end of the period.
  if (sub.periodEnd.getTime() - now.getTime() > DOWNGRADE_WINDOW_DAYS * DAY_MS)
    throw new AppError(
      'DOWNGRADE_NOT_ALLOWED_YET',
      `A lower plan can be bought in the last ${DOWNGRADE_WINDOW_DAYS} days of the period. Yours ends on ${iso(sub.periodEnd)?.slice(0, 10)}.`,
      { errors: [{ period_end: iso(sub.periodEnd) }] },
    );
  await checkFits(ctx, vendorId, plan);
  return priced(sub.periodEnd);
}

/**
 * Prices the purchase, then asks Stripe for a Checkout Session on the platform account, outside any transaction.
 * Older sessions of this vendor that are still open are ended: the newest purchase is the one being paid.
 */
export async function createSubscriptionPayment(
  ctx: Context,
  vendorId: string,
  input: { plan_id: string; months: number },
) {
  const plan = await findPlan(ctx.db, input.plan_id);
  const sub = await currentSubscription(ctx, vendorId);
  const p = await pricePurchase(ctx, vendorId, plan, input.months, sub);
  const account = await accountEmailOf(ctx.db, vendorId);
  const now = ctx.now();
  const id = uuidv7();
  const base = ctx.config.APP_BASE_URL;

  let session: Awaited<ReturnType<Context['payments']['createCheckout']>>;
  try {
    session = await ctx.payments.createCheckout({
      kind: 'subscription',
      reference: id,
      amount: p.amount,
      currency: plan.currency,
      description: `Selly ${plan.name}, ${input.months} ${input.months === 1 ? 'month' : 'months'}`,
      customerEmail: account ?? undefined,
      successUrl: `${base}/app/billing?paid=1`,
      cancelUrl: `${base}/app/billing`,
      expiresAt: new Date(now.getTime() + CHECKOUT_EXPIRY_MS),
    });
  } catch (err) {
    ctx.log.warn({ err: String(err), vendorId }, 'subscription checkout not created');
    throw new AppError(
      'PAYMENT_UNAVAILABLE',
      'The payment page could not be created. Try again in a few minutes.',
      { headers: { 'Retry-After': '60' } },
    );
  }

  const [row, older] = await ctx.db.transaction(async (tx) => {
    const older = await tx
      .update(sp)
      .set({ status: 'cancelled' })
      .where(and(eq(sp.vendorId, vendorId), eq(sp.status, 'pending')))
      .returning({ provider: sp.provider, providerSessionId: sp.providerSessionId });
    const [inserted] = await tx
      .insert(sp)
      .values({
        id,
        vendorId,
        subscriptionId: sub?.row.id ?? null,
        planId: plan.id,
        months: input.months,
        listPrice: p.listPrice,
        credit: p.credit,
        amount: p.amount,
        currency: plan.currency,
        provider: ctx.payments.name,
        providerSessionId: session.sessionId,
        checkoutUrl: session.url,
        expiresAt: session.expiresAt,
        periodStart: p.from,
        periodEnd: p.to,
        createdAt: now,
      })
      .returning();
    return [inserted as PaymentRow, older] as const;
  });
  for (const o of older) {
    if (o.provider !== ctx.payments.name) continue;
    await ctx.payments
      .expireCheckout(o.providerSessionId)
      .catch((err) =>
        ctx.log.warn({ err: String(err) }, 'could not end an older subscription checkout'),
      );
  }
  return paymentView(row, now);
}
// ---------------------------------------------------------------------------------------------- settlement

/** Tells the dashboard (subscription.updated) and the agent (entitlements.changed), in the caller's transaction. */
async function announce(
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
      next_plan_id: st.next?.planId ?? null,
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

/**
 * The new state of a subscription once a payment for `planId` and `months` is paid (the rules of section 3.7).
 * Every payment extends the service, even an unexpected one: money is never kept without service in return.
 */
function applyPayment(
  sub: SubRow | null,
  planId: string,
  months: number,
  now: Date,
): { values: Partial<SubRow>; from: Date; to: Date } {
  const fresh = (from: Date) => {
    const to = addMonths(from, months);
    return {
      values: {
        planId,
        nextPlanId: null,
        nextPlanAt: null,
        status: 'active' as SubscriptionStatus,
        currentPeriodStart: from,
        currentPeriodEnd: to,
        graceEndsAt: null,
      },
      from,
      to,
    };
  };
  if (!sub) return fresh(now);
  const st = stateOf(sub, now);
  if (st.status === 'grace' || st.status === 'suspended') return fresh(now);

  if (sub.status === 'trialing' && st.inTrial && sub.trialEndsAt) {
    const from = sub.trialEndsAt;
    const to = addMonths(from, months);
    const booked = planId === sub.planId ? {} : { nextPlanId: planId, nextPlanAt: from };
    return { values: { status: 'active', currentPeriodEnd: to, ...booked }, from, to };
  }

  // A booked plan that has started becomes the plan.
  const base: Partial<SubRow> = st.switched
    ? { planId: st.planId, currentPeriodStart: st.periodStart, nextPlanId: null, nextPlanAt: null }
    : {};
  const tail = st.next?.planId ?? st.planId;
  if (planId === tail || st.next) {
    // A renewal, or (rarely) a second payment for another plan while one is booked: extend the period.
    const from = maxDate(now, sub.currentPeriodEnd);
    const to = addMonths(from, months);
    return { values: { ...base, status: 'active', currentPeriodEnd: to }, from, to };
  }
  if (rank(planId) > rank(st.planId)) return fresh(now);
  // A lower plan, from the end of the period.
  const from = sub.currentPeriodEnd;
  const to = addMonths(from, months);
  return {
    values: {
      ...base,
      status: 'active',
      nextPlanId: planId,
      nextPlanAt: from,
      currentPeriodEnd: to,
    },
    from,
    to,
  };
}

export type SubscriptionSettleResult = 'settled' | 'duplicate' | 'unknown' | 'mismatch';
type Provider = PaymentRow['provider'];

/**
 * A subscription Checkout Session was paid. One transaction marks the payment paid and extends the subscription.
 * When the caller knows what Stripe charged, it must equal what we asked for. Idempotent: a second call changes
 * nothing.
 */
export async function settleSubscriptionPayment(
  ctx: Context,
  input: {
    provider: Provider;
    providerSessionId: string;
    paymentIntentId?: string | undefined;
    amount?: number | undefined;
    currency?: string | undefined;
  },
): Promise<SubscriptionSettleResult> {
  const now = ctx.now();
  return ctx.db.transaction(async (tx) => {
    const [pay] = await tx
      .select()
      .from(sp)
      .where(
        and(eq(sp.provider, input.provider), eq(sp.providerSessionId, input.providerSessionId)),
      );
    if (!pay) return 'unknown';
    if (pay.status === 'paid') return 'duplicate';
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
        'subscription payment does not match the amount we asked for: not settled',
      );
      await audit(tx, {
        actor: 'system',
        action: 'subscription.payment_mismatch',
        target: pay.vendorId,
        details: { payment_id: pay.id },
      });
      return 'mismatch';
    }
    // A late payment (expired or cancelled session) counts too: money is never kept without service in return.
    const claimed = await tx
      .update(sp)
      .set({
        status: 'paid',
        paidAt: now,
        providerPaymentIntentId: input.paymentIntentId ?? pay.providerPaymentIntentId,
      })
      .where(and(eq(sp.id, pay.id), eq(sp.status, pay.status)))
      .returning({ id: sp.id });
    if (claimed.length === 0) return 'duplicate';

    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.vendorId, pay.vendorId))
      .for('update');
    const next = applyPayment(sub ?? null, pay.planId, pay.months, now);
    let saved: SubRow | undefined;
    if (sub) {
      [saved] = await tx
        .update(subscriptions)
        .set({ ...next.values, updatedAt: now })
        .where(eq(subscriptions.id, sub.id))
        .returning();
    } else {
      [saved] = await tx
        .insert(subscriptions)
        .values({
          vendorId: pay.vendorId,
          planId: pay.planId,
          status: 'active',
          currentPeriodStart: next.from,
          currentPeriodEnd: next.to,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
    }
    const s = saved as SubRow;
    await tx
      .update(sp)
      .set({ subscriptionId: s.id, periodStart: next.from, periodEnd: next.to })
      .where(eq(sp.id, pay.id));
    await audit(tx, {
      actor: 'system',
      action: pay.status === 'pending' ? 'subscription.paid' : 'subscription.paid_late',
      target: pay.vendorId,
      details: {
        payment_id: pay.id,
        plan_id: pay.planId,
        months: pay.months,
        amount: pay.amount,
        currency: pay.currency,
      },
    });
    await announce(tx, s, now, { reason: 'paid', payment_id: pay.id });
    return 'settled';
  });
}

/** Subscription payments that expired in the last 24 hours: a late payment still buys its months. */
export async function reconcileLateSubscriptionPayments(
  ctx: Context,
  log?: { warn: (o: object, m: string) => void },
) {
  const now = ctx.now();
  const stale = await ctx.db
    .select()
    .from(sp)
    .where(
      and(
        inArray(sp.status, ['expired', 'cancelled']),
        eq(sp.provider, ctx.payments.name),
        gt(sp.expiresAt, new Date(now.getTime() - DAY_MS)),
      ),
    )
    .limit(500);
  let settled = 0;
  for (const pay of stale) {
    try {
      const found = await ctx.payments.lookupCheckout(pay.providerSessionId);
      if (
        found.status === 'paid' &&
        (await settleSubscriptionPayment(ctx, {
          provider: pay.provider,
          providerSessionId: pay.providerSessionId,
          paymentIntentId: found.paymentIntentId,
          amount: found.amount,
          currency: found.currency,
        })) === 'settled'
      )
        settled++;
    } catch (err) {
      log?.warn({ err: String(err), payment: pay.id }, 'late subscription lookup failed');
    }
  }
  return { checked: stale.length, settled };
}

/**
 * One pass over open subscription payments: settle the paid ones, expire the others past their deadline after one
 * last look. A session that cannot be looked up stays open 30 more minutes.
 */
export async function reconcileSubscriptionPayments(
  ctx: Context,
  log?: { warn: (o: object, m: string) => void },
) {
  const now = ctx.now();
  const open = await ctx.db
    .select()
    .from(sp)
    .where(and(eq(sp.status, 'pending'), eq(sp.provider, ctx.payments.name)))
    .limit(200);
  let settled = 0;
  let expired = 0;
  for (const pay of open) {
    let failed = false;
    try {
      const found = await ctx.payments.lookupCheckout(pay.providerSessionId);
      if (found.status === 'paid') {
        if (
          (await settleSubscriptionPayment(ctx, {
            provider: pay.provider,
            providerSessionId: pay.providerSessionId,
            paymentIntentId: found.paymentIntentId,
            amount: found.amount,
            currency: found.currency,
          })) === 'settled'
        )
          settled++;
        continue;
      }
    } catch (err) {
      failed = true;
      log?.warn({ err: String(err), payment: pay.id }, 'subscription checkout lookup failed');
    }
    const deadline = pay.expiresAt.getTime() + (failed ? UNREACHABLE_PROVIDER_GRACE_MS : 0);
    if (now.getTime() >= deadline) {
      const rows = await ctx.db
        .update(sp)
        .set({ status: 'expired' })
        .where(and(eq(sp.id, pay.id), eq(sp.status, 'pending')))
        .returning({ id: sp.id });
      expired += rows.length;
    }
  }
  return { checked: open.length, settled, expired };
}
// ---------------------------------------------------------------------------------------------- status job

/**
 * Persists what reads already compute: trial or period ended (grace), grace ended (suspended), a booked plan that
 * has started. Each change is a conditional update, so a payment settling at the same moment wins. Also sends the
 * renewal reminders 7, 3 and 1 days before the end, once each.
 */
export async function runSubscriptionJob(ctx: Context) {
  const now = ctx.now();
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(
      or(
        inArray(subscriptions.status, ['trialing', 'active', 'grace']),
        isNotNull(subscriptions.nextPlanId),
      ),
    );
  let changed = 0;
  let reminded = 0;
  for (const sub of rows) {
    const st = stateOf(sub, now);
    const set: Partial<SubRow> = {};
    if (st.switched) {
      Object.assign(set, {
        planId: st.planId,
        currentPeriodStart: st.periodStart,
        nextPlanId: null,
        nextPlanAt: null,
      });
    }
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
        if (set.status)
          await audit(tx, {
            actor: 'system',
            action: `subscription.${set.status}`,
            target: sub.vendorId,
            details: { from: sub.status },
          });
        await announce(tx, saved, now, { reason: set.status ? 'status' : 'plan_started' });
        return true;
      });
      if (done) changed++;
    }

    if (st.status === 'trialing' || st.status === 'active') {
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
