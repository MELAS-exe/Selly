// Cart quotes, order creation, Stripe Checkout Sessions for orders and the customer's view of an order
// (architecture.md sections 4.5, 4.6, 5.3.1, 6.2; design.md sections 3 and 4).
import { core } from '@selly/db';
import { and, desc, eq, inArray, sql } from '@selly/db/orm';
import { applyBps } from '@selly/money';
import { uuidv7 } from 'uuidv7';
import type { Context } from '../../context';
import { AppError } from '../../errors';
import { iso, money, orderNumber, publicToken } from '../../util';
import { requireOpen, type Vendor, vendorSettings } from '../catalog/store';
import { audit, publishEvent } from '../events/outbox';
import * as inventory from '../inventory/service';
import { expireSessions, orderEventData } from '../payments/service';
import { requireChargesEnabled } from '../payouts/service';

const { orders, orderItems, payments, customers, productVariants: pv, products } = core;

/** How long a customer has to pay. Stripe's own minimum for a Checkout Session is 30 minutes. */
const CHECKOUT_TTL_MS = 30 * 60_000;
const GRACE_MS = 2 * 60_000;
const MAX_PENDING_PER_CUSTOMER = 3;
const MAX_UNITS_PER_VARIANT = 5;

export interface CartItemInput {
  variant_id: string;
  quantity: number;
}
export interface DeliveryInput {
  method: 'delivery' | 'pickup';
  zone_id?: string | undefined;
  address_text?: string | undefined;
  note?: string | undefined;
}

export interface QuoteLine {
  variantId: string;
  productId: string;
  title: string;
  options: Record<string, string>;
  quantity: number;
  unitPrice: number;
}
export interface Quote {
  currency: string;
  lines: QuoteLine[];
  subtotal: number;
  deliveryFee: number;
  discount: number;
  total: number;
  maxDiscountPct: number;
  appliedDiscountPct: number;
}

/** Totals for a cart. Pure data from the database: the model and the browser never compute a total. */
export async function quoteCart(
  ctx: Context,
  vendor: Vendor,
  /** No delivery (the agent, while bargaining): items and discount only, no delivery fee. */
  input: { items: CartItemInput[]; delivery?: DeliveryInput | undefined },
  opts: { discountPct?: number } = {},
): Promise<Quote> {
  const settings = vendorSettings(vendor);
  await requireOpen(ctx, vendor);

  // The same variant twice is one line.
  const wanted = new Map<string, number>();
  for (const i of input.items)
    wanted.set(i.variant_id, (wanted.get(i.variant_id) ?? 0) + i.quantity);

  const rows = await ctx.db
    .select({ v: pv, p: products })
    .from(pv)
    .innerJoin(products, eq(products.id, pv.productId))
    .where(
      and(
        inArray(pv.id, [...wanted.keys()]),
        eq(products.vendorId, vendor.id),
        eq(products.status, 'active'),
      ),
    );

  const unknown = [...wanted.keys()].filter((id) => !rows.some((r) => r.v.id === id));
  if (unknown.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'Some items are not sold by this shop.', {
      errors: unknown.map((id) => ({
        field: 'items.variant_id',
        message: `Unknown variant ${id}`,
      })),
    });
  }

  const short: Record<string, unknown>[] = [];
  const lines: QuoteLine[] = rows.map(({ v, p }) => {
    const quantity = wanted.get(v.id) as number;
    if (p.priceCurrency !== vendor.currency) {
      throw new AppError(
        'VALIDATION_FAILED',
        'A product is priced in a different currency than the shop.',
      );
    }
    if (quantity > MAX_UNITS_PER_VARIANT) {
      throw new AppError(
        'VALIDATION_FAILED',
        `At most ${MAX_UNITS_PER_VARIANT} units of one item per order.`,
        {
          errors: [{ field: 'items.quantity', message: `Max ${MAX_UNITS_PER_VARIANT}` }],
        },
      );
    }
    if (v.onHand - v.reserved < quantity)
      short.push({ variant_id: v.id, available: Math.max(v.onHand - v.reserved, 0) });
    return {
      variantId: v.id,
      productId: p.id,
      title: p.title,
      options: v.options,
      quantity,
      unitPrice: v.priceOverride ?? p.priceAmount,
    };
  });
  if (short.length > 0)
    throw new AppError('OUT_OF_STOCK', 'Some items are no longer available.', { errors: short });

  let deliveryFee = 0;
  const d = input.delivery;
  if (!d) {
    // Priced without delivery: the caller says so to the customer and quotes again with it before ordering.
  } else if (d.method === 'delivery') {
    const zone = settings.delivery.zones.find((z) => z.id === d.zone_id);
    if (!zone) {
      throw new AppError('VALIDATION_FAILED', `Unknown delivery zone "${d.zone_id ?? ''}".`, {
        errors: [{ field: 'delivery.zone_id', message: 'Unknown zone' }],
      });
    }
    deliveryFee = zone.fee.amount;
  } else if (!settings.delivery.pickup.available) {
    throw new AppError('VALIDATION_FAILED', 'This shop does not offer pickup.', {
      errors: [{ field: 'delivery.method', message: 'Pickup not available' }],
    });
  }

  const subtotal = lines.reduce((n, l) => n + l.unitPrice * l.quantity, 0);
  const maxDiscountPct =
    settings.negotiation.mode === 'allow' ? settings.negotiation.maxDiscountPct : 0;
  const appliedDiscountPct = Math.min(opts.discountPct ?? 0, maxDiscountPct);
  const discount = Math.floor((subtotal * appliedDiscountPct) / 100);
  return {
    currency: vendor.currency,
    lines,
    subtotal,
    deliveryFee,
    discount,
    total: subtotal + deliveryFee - discount,
    maxDiscountPct,
    appliedDiscountPct,
  };
}

export const lineMoney = (q: Quote, l: QuoteLine) => ({
  variant_id: l.variantId,
  title: l.title,
  options: l.options,
  quantity: l.quantity,
  unit_price: money(l.unitPrice, q.currency),
  line_total: money(l.unitPrice * l.quantity, q.currency),
});

export interface CreateOrderInput {
  vendor: Vendor;
  channel: 'web' | 'whatsapp' | 'instagram';
  conversationRef?: string | undefined;
  customer: { display_name: string; phone_e164: string; email?: string | undefined };
  items: CartItemInput[];
  delivery: DeliveryInput;
  expectedTotal: { amount: number; currency: string };
  discountPct?: number;
  actor: string;
}

/**
 * Reserves the stock and records the order. No money moves yet: the customer pays on a Stripe Checkout Session
 * made by createCheckoutSession when they open the order page.
 */
export async function createOrder(ctx: Context, input: CreateOrderInput) {
  const { vendor } = input;
  const now = ctx.now();
  const quote = await quoteCart(ctx, vendor, input, { discountPct: input.discountPct ?? 0 });

  if (
    input.expectedTotal.amount !== quote.total ||
    input.expectedTotal.currency !== quote.currency
  ) {
    throw new AppError(
      'PRICE_CHANGED',
      `The total is now ${quote.total} ${quote.currency}, not ${input.expectedTotal.amount}.`,
      {
        errors: [{ expected: input.expectedTotal, actual: money(quote.total, quote.currency) }],
      },
    );
  }

  // Customers can only pay a vendor that Stripe lets take charges. Checked before any stock is held.
  await requireChargesEnabled(ctx, vendor.id);

  // Abuse limit: unpaid orders per customer.
  const [existing] = await ctx.db
    .select()
    .from(customers)
    .where(
      and(eq(customers.vendorId, vendor.id), eq(customers.phoneE164, input.customer.phone_e164)),
    );
  if (existing) {
    const [{ n } = { n: 0 }] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(eq(orders.customerId, existing.id), eq(orders.status, 'pending_payment')));
    if (n >= MAX_PENDING_PER_CUSTOMER) {
      throw new AppError(
        'TOO_MANY_PENDING_ORDERS',
        `You already have ${n} unpaid orders with this shop.`,
      );
    }
  }

  // Short code that is free for this vendor. A lost race hits the unique constraint and the client retries.
  let number = orderNumber();
  for (let i = 0; i < 5; i++) {
    const [taken] = await ctx.db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.vendorId, vendor.id), eq(orders.number, number)));
    if (!taken) break;
    number = orderNumber();
  }

  const created = await ctx.db.transaction(async (tx) => {
    let customerId = existing?.id;
    if (!customerId) {
      const [c] = await tx
        .insert(customers)
        .values({
          vendorId: vendor.id,
          displayName: input.customer.display_name,
          phoneE164: input.customer.phone_e164,
        })
        .returning({ id: customers.id });
      customerId = (c as { id: string }).id;
    }

    const [order] = await tx
      .insert(orders)
      .values({
        vendorId: vendor.id,
        customerId,
        number,
        publicToken: publicToken(),
        channel: input.channel,
        conversationRef: input.conversationRef ?? null,
        currency: quote.currency,
        subtotalAmount: quote.subtotal,
        deliveryFeeAmount: quote.deliveryFee,
        discountAmount: quote.discount,
        totalAmount: quote.total,
        customerEmail: input.customer.email ?? null,
        delivery: { ...input.delivery, contact_phone: input.customer.phone_e164 },
        expiresAt: new Date(now.getTime() + CHECKOUT_TTL_MS + GRACE_MS),
      })
      .returning();
    const o = order as typeof orders.$inferSelect;

    await tx.insert(orderItems).values(
      quote.lines.map((l) => ({
        orderId: o.id,
        variantId: l.variantId,
        quantity: l.quantity,
        unitPriceAmount: l.unitPrice,
        priceCurrency: quote.currency,
        titleSnapshot: l.title,
        optionsSnapshot: l.options,
      })),
    );
    await inventory.reserve(
      tx,
      o.id,
      quote.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
      input.actor,
    );
    await publishEvent(tx, {
      type: 'order.created',
      vendorId: vendor.id,
      key: o.id,
      data: orderEventData(ctx.config.APP_BASE_URL, o),
      now,
    });
    await audit(tx, { actor: input.actor, action: 'order.created', target: o.id });
    return o;
  });
  return orderCreatedView(ctx, created.id);
}

// ---------------------------------------------------------------------------------------------- checkout session

type PaymentRow = typeof payments.$inferSelect;

/**
 * The Stripe Checkout Session the customer pays on. Returns the live one when there is one; otherwise makes a new
 * session (an order that waited, or whose session ended). An expired order gets its stock again first, like a
 * fresh order, and fails with OUT_OF_STOCK when it is gone.
 */
export async function createCheckoutSession(ctx: Context, token: string) {
  const order = await findOrderByToken(ctx, token);
  if (order.status !== 'pending_payment' && order.status !== 'expired') {
    throw new AppError('VALIDATION_FAILED', `The order is already ${order.status}.`);
  }
  const vendor = await findVendorOf(ctx, order.vendorId);
  await requireOpen(ctx, vendor);

  const now = ctx.now();
  const live = await livePayment(ctx, order.id);
  if (live && order.status === 'pending_payment') return { payment: live, created: false };

  const { accountId } = await requireChargesEnabled(ctx, vendor.id);
  const paymentId = uuidv7();
  const base = ctx.config.APP_BASE_URL;
  const fee = applyBps(order.totalAmount, ctx.config.PLATFORM_FEE_BPS);
  // The provider is called outside any transaction: stock is never held while waiting on the network.
  let session: Awaited<ReturnType<Context['payments']['createCheckout']>>;
  try {
    session = await ctx.payments.createCheckout({
      kind: 'order',
      reference: paymentId,
      amount: order.totalAmount,
      currency: order.currency,
      description: `${vendor.displayName} order ${order.number}`,
      connectedAccountId: accountId,
      applicationFeeAmount: fee > 0 ? fee : undefined,
      customerEmail: order.customerEmail ?? undefined,
      successUrl: `${base}/c/${order.publicToken}?paid=1`,
      cancelUrl: `${base}/c/${order.publicToken}`,
      expiresAt: new Date(now.getTime() + CHECKOUT_TTL_MS),
    });
  } catch (err) {
    ctx.log.warn({ err: String(err), vendorId: vendor.id }, 'checkout session not created');
    throw new AppError(
      'PAYMENT_UNAVAILABLE',
      'The payment page could not be created. No stock is held by this attempt.',
      { headers: { 'Retry-After': '30' } },
    );
  }

  let stale: { provider: PaymentRow['provider']; providerSessionId: string }[] = [];
  try {
    const row = await ctx.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(orders).where(eq(orders.id, order.id)).for('update');
      const o = locked as typeof orders.$inferSelect;
      if (o.status === 'expired') {
        const items = await tx
          .select({ variantId: orderItems.variantId, quantity: orderItems.quantity })
          .from(orderItems)
          .where(eq(orderItems.orderId, o.id));
        await inventory.reserve(tx, o.id, items, 'system');
      } else if (o.status !== 'pending_payment') {
        throw new AppError('VALIDATION_FAILED', `The order is already ${o.status}.`);
      }
      stale = await tx
        .update(payments)
        .set({ status: 'cancelled' })
        .where(and(eq(payments.orderId, o.id), eq(payments.status, 'pending')))
        .returning({ provider: payments.provider, providerSessionId: payments.providerSessionId });
      const [p] = await tx
        .insert(payments)
        .values({
          id: paymentId,
          orderId: o.id,
          vendorId: o.vendorId,
          provider: ctx.payments.name,
          providerSessionId: session.sessionId,
          checkoutUrl: session.url,
          amount: o.totalAmount,
          currency: o.currency,
          applicationFeeAmount: fee,
          expiresAt: session.expiresAt,
          createdAt: now,
        })
        .returning();
      await tx
        .update(orders)
        .set({
          status: 'pending_payment',
          expiresAt: new Date(session.expiresAt.getTime() + GRACE_MS),
          updatedAt: now,
        })
        .where(eq(orders.id, o.id));
      return p as PaymentRow;
    });
    await expireSessions(ctx, stale);
    return { payment: row, created: true };
  } catch (err) {
    // The session was made but the order could not take it (no stock, paid meanwhile): end it.
    await expireSessions(ctx, [
      { provider: ctx.payments.name, providerSessionId: session.sessionId },
    ]);
    throw err;
  }
}

export const paymentView = (p: PaymentRow) => ({
  payment_id: p.id,
  status: p.status,
  checkout_url: p.checkoutUrl,
  expires_at: iso(p.expiresAt) as string,
});

/** The session a customer can still pay: pending and not past its expiry. */
async function livePayment(ctx: Context, orderId: string): Promise<PaymentRow | null> {
  const now = ctx.now();
  const rows = await ctx.db
    .select()
    .from(payments)
    .where(and(eq(payments.orderId, orderId), eq(payments.status, 'pending')))
    .orderBy(desc(payments.createdAt));
  return rows.find((p) => p.expiresAt > now) ?? null;
}

// ---------------------------------------------------------------------------------------------- views

type OrderRow = typeof orders.$inferSelect;

async function orderView(ctx: Context, o: OrderRow) {
  const items = await ctx.db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
  const cur = o.currency;
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    public_token: o.publicToken,
    items: items.map((i) => ({
      title: i.titleSnapshot,
      options: i.optionsSnapshot,
      quantity: i.quantity,
      unit_price: money(i.unitPriceAmount, i.priceCurrency),
    })),
    subtotal: money(o.subtotalAmount, cur),
    delivery_fee: money(o.deliveryFeeAmount, cur),
    discount: money(o.discountAmount, cur),
    total: money(o.totalAmount, cur),
    expires_at: iso(o.expiresAt),
    paid_at: iso(o.paidAt),
    fulfilled_at: iso(o.fulfilledAt),
  };
}

/** The payment a customer should see: the paid one, else the newest still payable, else the newest. */
async function currentPayment(ctx: Context, orderId: string) {
  const now = ctx.now();
  const all = await ctx.db
    .select()
    .from(payments)
    .where(eq(payments.orderId, orderId))
    .orderBy(desc(payments.createdAt));
  return (
    all.find((p) => p.status === 'paid') ??
    all.find((p) => p.status === 'pending' && p.expiresAt > now) ??
    all[0] ??
    null
  );
}

async function orderCreatedView(ctx: Context, orderId: string) {
  const [o] = await ctx.db.select().from(orders).where(eq(orders.id, orderId));
  const order = o as OrderRow;
  return {
    order: await orderView(ctx, order),
    checkout_url: `${ctx.config.APP_BASE_URL}/c/${order.publicToken}`,
  };
}

export async function findOrderByToken(ctx: Context, token: string): Promise<OrderRow> {
  const [o] = await ctx.db.select().from(orders).where(eq(orders.publicToken, token));
  if (!o) throw new AppError('NOT_FOUND', 'This order link is not valid or has expired.');
  return o;
}

async function findVendorOf(ctx: Context, vendorId: string): Promise<Vendor> {
  const [vendor] = await ctx.db.select().from(core.vendors).where(eq(core.vendors.id, vendorId));
  return vendor as Vendor;
}

/** What a payment looks like to the customer: the checkout link only while it can still be paid. */
function paymentSummary(ctx: Context, p: PaymentRow | null) {
  if (!p) return null;
  const payable = p.status === 'pending' && p.expiresAt > ctx.now();
  return {
    payment_id: p.id,
    status: p.status,
    checkout_url: payable ? p.checkoutUrl : null,
    expires_at: iso(p.expiresAt) as string,
  };
}

export async function checkoutView(ctx: Context, token: string) {
  const o = await findOrderByToken(ctx, token);
  const v = await findVendorOf(ctx, o.vendorId);
  return {
    order: await orderView(ctx, o),
    payment: paymentSummary(ctx, await currentPayment(ctx, o.id)),
    store: {
      slug: v.slug,
      display_name: v.displayName,
      contact_phone_e164: v.contactPhoneE164,
    },
  };
}

export async function checkoutStatus(ctx: Context, token: string) {
  const o = await findOrderByToken(ctx, token);
  const p = await currentPayment(ctx, o.id);
  return {
    status: o.status,
    payment_status: p?.status ?? null,
    expires_at: iso(o.expiresAt),
    paid_at: iso(o.paidAt),
    fulfilled_at: iso(o.fulfilledAt),
  };
}
