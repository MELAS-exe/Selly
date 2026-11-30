// Payouts through Stripe Connect (design.md section 4): the vendor's Express account, mirrored from Stripe.
// Orders are destination charges to this account, so a vendor whose account cannot take charges cannot take orders.
import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import type { Context, Database } from '../../context';
import { AppError } from '../../errors';
import type { Session } from '../auth/service';
import { accountOf } from '../auth/service';
import type { Vendor } from '../catalog/store';
import { notifyVendor } from '../events/notifications';
import { audit } from '../events/outbox';
import type { AccountStatus } from '../payments/provider';

const { stripeAccounts } = core;
type AccountRow = typeof stripeAccounts.$inferSelect;

export type PayoutStatus = 'not_started' | 'pending' | 'active' | 'restricted';

/**
 * not_started: no Stripe account yet. active: it can take charges and pay out. pending: onboarding is not finished.
 * restricted: it was submitted but Stripe has disabled charges or payouts (more information is due).
 */
export function payoutStatus(
  row: Pick<AccountRow, 'chargesEnabled' | 'payoutsEnabled' | 'detailsSubmitted'> | undefined,
): PayoutStatus {
  if (!row) return 'not_started';
  if (row.chargesEnabled && row.payoutsEnabled) return 'active';
  if (!row.detailsSubmitted) return 'pending';
  return 'restricted';
}

export async function findAccount(db: Database, vendorId: string) {
  const [row] = await db.select().from(stripeAccounts).where(eq(stripeAccounts.vendorId, vendorId));
  return row;
}

export function payoutsView(ctx: Pick<Context, 'payments'>, row: AccountRow | undefined) {
  // The fake provider counts every vendor as onboarded, so development needs no Stripe account.
  if (!row && ctx.payments.name === 'fake') {
    return {
      status: 'active' as PayoutStatus,
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      requirements_due: [] as string[],
    };
  }
  return {
    status: payoutStatus(row),
    charges_enabled: row?.chargesEnabled ?? false,
    payouts_enabled: row?.payoutsEnabled ?? false,
    details_submitted: row?.detailsSubmitted ?? false,
    requirements_due: row?.requirementsDue ?? [],
  };
}

/**
 * Writes what Stripe says about an account. When the state changed, the vendor's dashboard hears about it
 * (`payouts.updated`). Returns the new row.
 */
export async function mirrorAccount(
  ctx: Context,
  stripeAccountId: string,
  status: AccountStatus,
): Promise<AccountRow | null> {
  const now = ctx.now();
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(stripeAccounts)
      .where(eq(stripeAccounts.stripeAccountId, stripeAccountId))
      .for('update');
    if (!row) return null;
    const changed =
      row.chargesEnabled !== status.chargesEnabled ||
      row.payoutsEnabled !== status.payoutsEnabled ||
      row.detailsSubmitted !== status.detailsSubmitted ||
      row.requirementsDue.join() !== status.requirementsDue.join();
    if (!changed) return row;
    const [saved] = await tx
      .update(stripeAccounts)
      .set({
        chargesEnabled: status.chargesEnabled,
        payoutsEnabled: status.payoutsEnabled,
        detailsSubmitted: status.detailsSubmitted,
        requirementsDue: status.requirementsDue,
        updatedAt: now,
      })
      .where(eq(stripeAccounts.id, row.id))
      .returning();
    const next = saved as AccountRow;
    await notifyVendor(tx, {
      vendorId: row.vendorId,
      type: 'payouts.updated',
      data: { ...payoutsView(ctx, next) },
      now,
    });
    await audit(tx, {
      actor: 'system',
      action: 'payouts.updated',
      target: row.vendorId,
      details: { status: payoutStatus(next) },
    });
    return next;
  });
}

/** The vendor's payout state, refreshed from Stripe when an account exists (a Stripe outage keeps the stored one). */
export async function currentPayouts(ctx: Context, vendorId: string) {
  let row = await findAccount(ctx.db, vendorId);
  if (row) {
    try {
      row =
        (await mirrorAccount(
          ctx,
          row.stripeAccountId,
          await ctx.payments.accountStatus(row.stripeAccountId),
        )) ?? row;
    } catch (err) {
      ctx.log.warn({ err: String(err), vendorId }, 'could not refresh the Stripe account');
    }
  }
  return payoutsView(ctx, row);
}

/** Can this shop's customers pay? Reads the stored state only. */
export async function payoutsReady(ctx: Context, vendorId: string): Promise<boolean> {
  if (ctx.payments.name === 'fake') return true;
  return !!(await findAccount(ctx.db, vendorId))?.chargesEnabled;
}

/**
 * The account an order's money goes to, or PAYMENT_UNAVAILABLE. A stored "not enabled" is checked against Stripe
 * once, in case the `account.updated` webhook has not arrived yet.
 */
export async function requireChargesEnabled(
  ctx: Context,
  vendorId: string,
): Promise<{ accountId: string | undefined }> {
  if (ctx.payments.name === 'fake') return { accountId: undefined };
  let row = await findAccount(ctx.db, vendorId);
  if (row && !row.chargesEnabled) {
    try {
      row =
        (await mirrorAccount(
          ctx,
          row.stripeAccountId,
          await ctx.payments.accountStatus(row.stripeAccountId),
        )) ?? row;
    } catch (err) {
      ctx.log.warn({ err: String(err), vendorId }, 'could not refresh the Stripe account');
    }
  }
  if (!row?.chargesEnabled) {
    throw new AppError(
      'PAYMENT_UNAVAILABLE',
      'This shop cannot take card payments yet: the vendor has not finished setting up payouts.',
    );
  }
  return { accountId: row.stripeAccountId };
}

/** A link into Stripe's hosted onboarding. Creates the Express account on the first call. */
export async function startOnboarding(
  ctx: Context,
  vendor: Vendor,
  session: Session,
  country?: string | undefined,
) {
  let row = await findAccount(ctx.db, vendor.id);
  if (!row) {
    const account = await accountOf(ctx.db, session.accountId);
    const created = await ctx.payments.createConnectedAccount({
      vendorId: vendor.id,
      email: account.email,
      country: country ?? ctx.config.STRIPE_CONNECT_COUNTRY_DEFAULT,
    });
    const status = await ctx.payments.accountStatus(created.accountId);
    await ctx.db
      .insert(stripeAccounts)
      .values({
        vendorId: vendor.id,
        stripeAccountId: created.accountId,
        chargesEnabled: status.chargesEnabled,
        payoutsEnabled: status.payoutsEnabled,
        detailsSubmitted: status.detailsSubmitted,
        requirementsDue: status.requirementsDue,
        createdAt: ctx.now(),
        updatedAt: ctx.now(),
      })
      .onConflictDoNothing();
    row = await findAccount(ctx.db, vendor.id);
    await audit(ctx.db, {
      actor: `vendor:${vendor.id}`,
      action: 'payouts.account_created',
      target: vendor.id,
      details: { stripe_account: created.accountId },
    });
  }
  const base = ctx.config.APP_BASE_URL;
  const link = await ctx.payments.accountOnboardingLink(
    (row as AccountRow).stripeAccountId,
    `${base}/app/payouts?return=1`,
    `${base}/app/payouts?refresh=1`,
  );
  return { url: link.url };
}

export async function dashboardLink(ctx: Context, vendorId: string) {
  const row = await findAccount(ctx.db, vendorId);
  if (!row) throw new AppError('NOT_FOUND', 'No payout account yet. Start the payout setup first.');
  return ctx.payments.accountDashboardLink(row.stripeAccountId);
}
