// The vendor's shop: creation after sign-in, profile and settings (architecture.md section 5.2 group D).
import { core } from '@selly/db';
import { eq, sql } from '@selly/db/orm';
import { isSupportedCurrency } from '@selly/money';
import { z } from 'zod';
import type { Context } from '../../context';
import { AppError } from '../../errors';
import { iso } from '../../util';
import type { Session } from '../auth/service';
import { alertSettings, bannerView, type Vendor, vendorSettings } from '../catalog/store';
import { audit } from '../events/outbox';
import { DISPLAY_WIDTH, processUpload, WIDTHS } from '../media/images';
import { payoutsReady } from '../payouts/service';
import { startTrial, TRIAL_PLAN } from '../subscriptions/billing';
import { currentSubscription } from '../subscriptions/service';

const { vendors, vendorAccounts, vendorSessions, products } = core;

/** Words a shop cannot take as its slug: they name our own pages or would mislead customers. */
const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'help',
  'login',
  'pricing',
  'selly',
  'signup',
  'support',
  'www',
]);
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const E164 = /^\+[1-9][0-9]{7,14}$/;

export async function vendorView(ctx: Context, v: Vendor) {
  const [sub, payouts] = await Promise.all([
    currentSubscription(ctx, v.id),
    payoutsReady(ctx, v.id),
  ]);
  const blockers: ('payouts_missing' | 'subscription_required' | 'subscription_suspended')[] = [];
  if (!payouts) blockers.push('payouts_missing');
  if (!sub) blockers.push('subscription_required');
  else if (sub.status === 'suspended') blockers.push('subscription_suspended');
  // Published: a running plan (storeState). Without finished payouts the shop is shown and answers questions, but
  // takes no orders (accepting_orders).
  const live = v.status === 'active' && !blockers.some((b) => b.startsWith('subscription_'));
  const s = vendorSettings(v);
  const raw = v.settings as {
    agent?: { keep_logs?: boolean };
  };
  return {
    id: v.id,
    display_name: v.displayName,
    slug: v.slug,
    contact_phone_e164: v.contactPhoneE164,
    currency: v.currency,
    locale: v.locale,
    status: v.status,
    store_url: `${ctx.config.APP_BASE_URL}/s/${v.slug}`,
    settings: {
      delivery: s.delivery,
      hours: s.hours,
      policies: s.policies,
      agent: {
        enabled: s.agentEnabled,
        tone: s.tone,
        negotiation: { mode: s.negotiation.mode, max_discount_pct: s.negotiation.maxDiscountPct },
        keep_logs: raw.agent?.keep_logs ?? true,
      },
      branding: {
        logo_key: s.branding.logoKey,
        logo_url: s.branding.logoKey ? `${ctx.config.CDN_BASE_URL}/${s.branding.logoKey}` : null,
        primary_color: s.branding.primaryColor,
        accent_color: s.branding.accentColor,
        background_color: s.branding.backgroundColor,
        banner: s.branding.banner
          ? { ...bannerView(ctx, s.branding.banner), image_key: s.branding.banner.imageKey }
          : null,
        hero: s.branding.hero,
      },
      alerts: alertSettings(v),
    },
    live,
    accepting_orders: live && payouts,
    live_blockers: blockers,
    created_at: iso(v.createdAt) as string,
  };
}

const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const currencyBody = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isSupportedCurrency, 'This currency is not supported.');

export const createBody = z.strictObject({
  display_name: z.string().trim().min(2).max(60),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG, 'Use 3 to 40 characters: a-z, 0-9 and hyphens, not at the ends.'),
  contact_phone_e164: z
    .string()
    .regex(E164, 'Use the international format, e.g. +14155550123')
    .optional(),
  currency: currencyBody.optional(),
  locale: z.string().regex(LOCALE).max(20).optional(),
});

/** The shop of a signed-in account that has none yet. The account owns it. */
export async function createVendor(ctx: Context, s: Session, body: z.infer<typeof createBody>) {
  if (s.vendorId) throw new AppError('VALIDATION_FAILED', 'This session already has a shop.');
  if (RESERVED_SLUGS.has(body.slug)) {
    throw new AppError('VALIDATION_FAILED', `The slug "${body.slug}" is reserved.`, {
      errors: [{ field: 'slug', message: 'Reserved' }],
    });
  }
  const vendor = await ctx.db.transaction(async (tx) => {
    const [owner] = await tx
      .select()
      .from(vendorAccounts)
      .where(eq(vendorAccounts.id, s.accountId))
      .for('update');
    if (owner?.vendorId)
      throw new AppError('VALIDATION_FAILED', 'This account already has a shop. Sign in again.');
    const [taken] = await tx
      .select({ id: vendors.id })
      .from(vendors)
      .where(eq(vendors.slug, body.slug));
    if (taken) {
      throw new AppError('VALIDATION_FAILED', `The slug "${body.slug}" is already used.`, {
        errors: [{ field: 'slug', message: 'Already used' }],
      });
    }
    const [v] = await tx
      .insert(vendors)
      .values({
        displayName: body.display_name,
        slug: body.slug,
        contactPhoneE164: body.contact_phone_e164 ?? null,
        currency: body.currency ?? 'USD',
        locale: body.locale ?? 'en-US',
        // The agent waits until the shop is live and the vendor switches it on.
        settings: { agent: { enabled: false } },
      })
      .returning();
    const created = v as Vendor;
    await tx
      .update(vendorAccounts)
      .set({ vendorId: created.id })
      .where(eq(vendorAccounts.id, s.accountId));
    // Every open session of this account now belongs to the shop.
    await tx
      .update(vendorSessions)
      .set({ vendorId: created.id })
      .where(eq(vendorSessions.accountId, s.accountId));
    await audit(tx, {
      actor: `vendor:${created.id}`,
      action: 'vendor.created',
      target: created.id,
      details: { slug: created.slug },
    });
    return created;
  });
  // Every new shop starts on the free trial. An account that already had one gets none: the shop then needs a plan.
  await startTrial(ctx, vendor.id, TRIAL_PLAN).catch((err) => {
    if (!(err instanceof AppError && err.code === 'TRIAL_ALREADY_USED'))
      ctx.log.warn({ err: String(err), vendorId: vendor.id }, 'trial not started');
  });
  return vendorView(ctx, vendor);
}
/** A zone name without case, accents or extra spaces: "Côte  Nord" and "cote nord" are one zone. */
const zoneKey = (label: string) =>
  label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const heroLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);

const money = z.object({
  amount: z.number().int().min(0),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const settingsPatch = z.strictObject({
  delivery: z
    .strictObject({
      zones: z
        .array(
          z.strictObject({
            id: z.string().regex(/^[a-z0-9-]{1,40}$/),
            label: z.string().trim().min(1).max(60),
            fee: money,
          }),
        )
        .max(20)
        // One name, one price: the assistant matches a customer's place on the name.
        .refine(
          (zones) => new Set(zones.map((z) => zoneKey(z.label))).size === zones.length,
          'Two delivery zones have the same name.',
        )
        .optional(),
      pickup: z
        .strictObject({ available: z.boolean(), address_text: z.string().max(200).nullable() })
        .optional(),
    })
    .optional(),
  hours: z
    .array(
      z.strictObject({
        days: z.string().min(1).max(30),
        open: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/),
        close: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/),
      }),
    )
    .max(14)
    .optional(),
  policies: z
    .strictObject({
      returns: z.string().max(500).optional(),
      payment: z.string().max(500).optional(),
    })
    .optional(),
  agent: z
    .strictObject({
      enabled: z.boolean().optional(),
      tone: z.enum(['friendly', 'formal']).optional(),
      negotiation: z
        .strictObject({
          mode: z.enum(['fixed', 'allow']),
          max_discount_pct: z.number().int().min(0).max(30),
        })
        .optional(),
      keep_logs: z.boolean().optional(),
    })
    .optional(),
  branding: z
    .strictObject({
      logo_key: z.string().max(200).nullable().optional(),
      primary_color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour, e.g. #173B32')
        .optional(),
      accent_color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour, e.g. #8AAE4A')
        .optional(),
      background_color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour, e.g. #F6F4F0')
        .nullable()
        .optional(),
      banner: z
        .strictObject({
          text: z.string().trim().max(140),
          href: z.string().url().max(500).nullable().optional(),
          image_key: z.string().max(200).nullable().optional(),
        })
        .nullable()
        .optional(),
      // An empty line goes back to the storefront's default.
      hero: z
        .strictObject({
          eyebrow: heroLine(60),
          title: heroLine(90),
          text: heroLine(240),
          cta: heroLine(30),
        })
        .optional(),
    })
    .optional(),
  alerts: z
    .strictObject({
      web_push: z.boolean().optional(),
      // The address itself is set with POST /vendors/me/alerts/email and its code.
      email_enabled: z.boolean().optional(),
    })
    .optional(),
});
export const patchBody = z
  .strictObject({
    display_name: z.string().trim().min(2).max(60).optional(),
    contact_phone_e164: z.string().regex(E164).nullable().optional(),
    currency: currencyBody.optional(),
    locale: z.string().regex(LOCALE).max(20).optional(),
    settings: settingsPatch.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to change.');

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** `settings` is merged one level deep (docs/api.json): `{agent: {tone}}` keeps the other agent settings. */
export function mergeSettings(old: Record<string, unknown>, patch: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...old };
  for (const [k, v] of Object.entries(patch))
    out[k] = isObj(old[k]) && isObj(v) ? { ...old[k], ...v } : v;
  return out;
}

export async function patchVendor(ctx: Context, v: Vendor, body: z.infer<typeof patchBody>) {
  // A new logo upload is processed (resized, re-encoded, EXIF dropped) before anything is stored, like a product
  // image: a bad photo must change nothing. Only a freshly uploaded key is processed; a key already on the vendor
  // (unchanged) or null (removed) passes straight through.
  const currentLogoKey = vendorSettings(v).branding.logoKey;
  let patchedSettings = body.settings;
  if (
    patchedSettings?.branding &&
    'logo_key' in patchedSettings.branding &&
    patchedSettings.branding.logo_key &&
    patchedSettings.branding.logo_key !== currentLogoKey
  ) {
    const prepared = await processUpload(ctx.media, v.id, patchedSettings.branding.logo_key);
    patchedSettings = {
      ...patchedSettings,
      branding: { ...patchedSettings.branding, logo_key: prepared.storageKey },
    };
  }
  // The banner's picture, the same way.
  const banner = patchedSettings?.branding?.banner;
  if (
    banner?.image_key &&
    banner.image_key !== vendorSettings(v).branding.banner?.imageKey &&
    patchedSettings?.branding
  ) {
    const prepared = await processUpload(ctx.media, v.id, banner.image_key);
    // A full-width picture: the widest variant, not the 640 px one product cards use.
    const widest = prepared.storageKey.replace(
      `/${DISPLAY_WIDTH}.webp`,
      `/${Math.max(...WIDTHS)}.webp`,
    );
    patchedSettings = {
      ...patchedSettings,
      branding: {
        ...patchedSettings.branding,
        banner: { ...banner, image_key: widest },
      },
    };
  }

  const settings = patchedSettings ? mergeSettings(v.settings, patchedSettings) : v.settings;
  const next = vendorSettings({ ...v, settings });

  const currency = body.currency ?? v.currency;
  if (currency !== v.currency) {
    const [{ n } = { n: 0 }] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(products)
      .where(eq(products.vendorId, v.id));
    if (n > 0)
      throw new AppError(
        'VALIDATION_FAILED',
        'The currency cannot change once the shop has products.',
        { errors: [{ field: 'currency', message: 'Shop has products' }] },
      );
  }
  if (next.delivery.zones.some((z) => z.fee.currency !== currency)) {
    throw new AppError('VALIDATION_FAILED', `Delivery fees must be in ${currency}.`, {
      errors: [{ field: 'settings.delivery.zones', message: 'Wrong currency' }],
    });
  }
  if (body.settings?.alerts?.email_enabled) {
    const sub = await currentSubscription(ctx, v.id);
    if (!sub?.limits.email_alerts)
      throw new AppError('FEATURE_NOT_IN_PLAN', 'Email alerts need the Pro or Business plan.');
  }

  const [updated] = await ctx.db
    .update(vendors)
    .set({
      ...(body.display_name !== undefined ? { displayName: body.display_name } : {}),
      ...(body.contact_phone_e164 !== undefined
        ? { contactPhoneE164: body.contact_phone_e164 }
        : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.locale !== undefined ? { locale: body.locale } : {}),
      settings,
      updatedAt: ctx.now(),
    })
    .where(eq(vendors.id, v.id))
    .returning(); // TODO (media): purge the store's CDN URLs once the CDN is configured.
  return vendorView(ctx, updated as Vendor);
}
