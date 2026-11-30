// Agent tools (architecture.md section 8.3). The vendor id is never a tool parameter: it comes from
// the conversation, fixed server-side (section 8.1). The tool list is chosen by role before the model
// is called, so a customer conversation never sees vendor tools (section 8.4).

import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CallContext, CoreClient } from '../core/client';
import type { AgentProfile, Card, CartQuote, Money, QuickReply } from '../core/types';
import type { LlmToolDef } from '../engine/llm';
import { withDisplay } from '../engine/money';
import { CoreError } from '../errors';
import { type Lang, langOfLocale, pick } from '../i18n';
import { UUID_RE } from '../ids';
import type { Conversation, ConversationState, UndoAction } from '../store/types';
import type { ProductExtractor } from '../vision';
import { lowConfidenceFields, toDraftExtracted } from '../vision';

export interface HandoffRequest {
  reason:
    | 'customer_request'
    | 'negotiation'
    | 'complaint'
    | 'unsure'
    | 'other'
    | 'payment_unavailable';
  summary: string;
}

/** Everything a tool may touch, set by the server for this turn. */
export interface ToolContext {
  core: CoreClient;
  conversation: Conversation;
  profile: AgentProfile;
  call: CallContext;
  /** Mutable copy of the conversation state; saved after the turn. */
  state: ConversationState;
  /** Image keys attached to the vendor's message in this turn (the only ones a draft may use). */
  imageKeys: string[];
  extractor: ProductExtractor;
  /** Pauses or resumes the bot for this chat or all chats (vendor assistant). */
  setBotMode(
    scope: 'all' | 'conversation',
    mode: 'bot' | 'paused',
    minutes?: number,
  ): Promise<void>;
  reportDraftUsage(reference: string): Promise<void>;
  out: {
    cards: Card[];
    quickReplies: QuickReply[];
    handoff?: HandoffRequest;
    /** Amounts seen in tool results this turn: a price in the reply must be one of them (P5). */
    amounts: Set<number>;
  };
}

interface ToolSpec<S extends z.ZodType> {
  name: string;
  description: string;
  input: S;
  run(input: z.infer<S>, ctx: ToolContext): Promise<unknown>;
}

const tool = <S extends z.ZodType>(spec: ToolSpec<S>) => spec as unknown as ToolSpec<z.ZodType>;

const money = z.strictObject({
  amount: z.number().int().min(0).describe('integer minor units: $20.00 is 2000'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .describe('ISO 4217 code of the shop currency'),
});
const items = z
  .array(
    z.strictObject({
      variant_id: z.uuid().describe('variant_id from search_products or get_product'),
      quantity: z.number().int().min(1).max(5),
    }),
  )
  .min(1)
  .max(10);
const orderNumber = z
  .string()
  .regex(/^[A-Za-z0-9]{3,12}$/)
  .describe('short order number, for example A7K2');
const delivery = z.strictObject({
  method: z.enum(['delivery', 'pickup']),
  zone_id: z
    .string()
    .optional()
    .describe('id of a delivery zone from the shop profile, required for delivery'),
  address_text: z.string().max(300).optional(),
  note: z.string().max(300).optional(),
});

/** Button labels follow the shop's language (English unless the shop locale is French, Spanish or Portuguese). */
const label = (ctx: ToolContext, texts: { en: string } & Partial<Record<Lang, string>>) =>
  pick(langOfLocale(ctx.profile.locale), texts);
const CONFIRM = { en: 'Confirm', fr: 'Valider', es: 'Confirmar', pt: 'Confirmar' };
const EDIT = { en: 'Edit', fr: 'Modifier', es: 'Editar', pt: 'Editar' };
const UNDO = { en: 'Undo', fr: 'Annuler', es: 'Deshacer', pt: 'Desfazer' };

function rememberAmounts(ctx: ToolContext, ...values: (Money | null | undefined)[]) {
  for (const v of values) if (v) ctx.out.amounts.add(v.amount);
}

function addCard(ctx: ToolContext, card: Card) {
  const keyOf = (c: Card) =>
    c.type === 'product' ? c.product_id : c.type === 'order' ? c.number : 'cart';
  const key = keyOf(card);
  ctx.out.cards = ctx.out.cards.filter((c) => keyOf(c) !== key);
  ctx.out.cards.push(card);
  if (ctx.out.cards.length > 3) ctx.out.cards.shift();
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- sales agent

const searchProducts = tool({
  name: 'search_products',
  description:
    "Searches the shop's catalog. Returns up to 5 products with price, link and available stock per variant. Use it for any question about price, availability, size or color.",
  input: z.strictObject({
    query: z.string().min(1).describe('the customer\'s words, for example "black dress"'),
    size: z.string().optional().describe('normalised size, for example "42" or "M"'),
    color: z.string().optional().describe('color as the catalog writes it, for example "black"'),
    max_price: z
      .number()
      .int()
      .optional()
      .describe('highest price in minor units of the shop currency: $50.00 is 5000'),
    limit: z.number().int().min(1).max(5).optional(),
  }),
  async run(p, ctx) {
    const res = await ctx.core.searchProducts(
      ctx.conversation.vendorId,
      {
        q: p.query,
        size: p.size,
        color: p.color,
        max_price: p.max_price,
        limit: p.limit ?? 5,
      },
      ctx.call,
    );
    for (const r of res.results.slice(0, 3)) {
      rememberAmounts(ctx, r.price);
      addCard(ctx, {
        type: 'product',
        product_id: r.product_id,
        title: r.title,
        price: r.price,
        image_url: r.image_url,
        url: r.url,
      });
    }
    // Keep only the most relevant cards: the ones the reply is about are added last.
    return res;
  },
});

const getProduct = tool({
  name: 'get_product',
  description: 'Product detail: description, options, variants and available stock.',
  input: z.strictObject({ product_id: z.uuid() }),
  async run(p, ctx) {
    const d = await ctx.core.getProduct(ctx.conversation.vendorId, p.product_id, ctx.call);
    rememberAmounts(ctx, d.price, ...d.variants.map((v) => v.price));
    ctx.state.productInView = d.id;
    addCard(ctx, {
      type: 'product',
      product_id: d.id,
      title: d.title,
      price: d.price,
      image_url: d.images[0]?.url ?? null,
      url: d.url,
    });
    return d;
  },
});

const quoteCart = tool({
  name: 'quote_cart',
  description:
    'Computes the exact total (items, delivery, discount) on the shop side. Required before create_order, with the delivery. Never compute a total yourself. discount_pct is the requested discount; the shop caps it at max_discount_pct. Without delivery the price is computed before delivery (delivery_included false): useful to answer a haggling customer right away; say "before delivery" then. If the size is not chosen yet, take any in-stock variant of the product.',
  input: z.strictObject({
    items,
    delivery: delivery.optional(),
    discount_pct: z.number().int().min(0).max(100).optional(),
  }),
  async run(p, ctx) {
    const quote = await ctx.core.createCartQuote(ctx.conversation.vendorId, p, ctx.call);
    rememberQuote(ctx, p, quote);
    return quote;
  },
});

function rememberQuote(
  ctx: ToolContext,
  req: {
    items: { variant_id: string; quantity: number }[];
    delivery?: unknown;
    discount_pct?: number;
  },
  quote: CartQuote,
) {
  rememberAmounts(
    ctx,
    quote.subtotal,
    quote.delivery_fee,
    quote.discount,
    quote.total,
    ...quote.lines.flatMap((l) => [l.unit_price, l.line_total]),
  );
  ctx.state.cart = req.items;
  ctx.state.lastQuote = {
    items: req.items,
    delivery: req.delivery,
    total: quote.total,
    ...(req.discount_pct ? { discountPct: req.discount_pct } : {}),
  };
  ctx.state.lastQuoteTotal = quote.total;
}

const createOrder = tool({
  name: 'create_order',
  description:
    'Creates the order and its secure Stripe checkout link. Only after an explicit "yes" from the customer to the total quote_cart announced, with the same items and the same delivery. Needs the customer\'s name and phone number (international format, +14155550100).',
  input: z.strictObject({
    items,
    delivery,
    customer: z.strictObject({
      display_name: z.string().min(2).max(60),
      phone_e164: z
        .string()
        .regex(/^\+[1-9][0-9]{7,14}$/)
        .describe('international format, for example +14155550100'),
    }),
  }),
  async run(p, ctx) {
    const q = ctx.state.lastQuote;
    // Only what sets the price must match the quote: the method and the zone. The address and the note
    // often come with the customer's « oui »; asking for a new quote then meant a second confirmation.
    const priced = (d: unknown) => {
      const x = (d ?? {}) as { method?: unknown; zone_id?: unknown };
      return { method: x.method, zone_id: x.zone_id ?? null };
    };
    if (!q || !sameJson(q.items, p.items) || !sameJson(priced(q.delivery), priced(p.delivery))) {
      return {
        error: 'QUOTE_REQUIRED',
        hint: 'Call quote_cart with these items and this delivery, state the total to the customer and wait for their agreement.',
      };
    }
    // Same quote and customer give the same key, so a retry never creates a second order.
    const idempotencyKey = createHash('sha256')
      .update(JSON.stringify([ctx.conversation.id, q, p.customer]))
      .digest('hex')
      .slice(0, 40);
    const order = await ctx.core.createOrder(
      ctx.conversation.vendorId,
      {
        conversation_ref: ctx.conversation.id,
        customer: p.customer,
        items: p.items,
        delivery: p.delivery,
        // Core caps the discount again and requires expected_total to equal its own total.
        ...(q.discountPct ? { discount_pct: q.discountPct } : {}),
        expected_total: q.total,
      },
      idempotencyKey,
      ctx.call,
    );
    rememberAmounts(ctx, order.total);
    ctx.state.lastOrderNumber = order.number;
    ctx.state.orders = { ...(ctx.state.orders ?? {}), [order.number]: order.checkout_url };
    ctx.state.customer = p.customer;
    ctx.state.cart = undefined;
    ctx.state.lastQuote = undefined;
    ctx.out.cards = ctx.out.cards.filter((c) => c.type !== 'product');
    addCard(ctx, {
      type: 'order',
      number: order.number,
      status: 'pending_payment',
      total: order.total,
      checkout_url: order.checkout_url,
      expires_at: order.expires_at,
    });
    return order;
  },
});

const getOrderStatus = tool({
  name: 'get_order_status',
  description: 'Status of an order by its short number (for example A7K2).',
  input: z.strictObject({ number: orderNumber }),
  async run(p, ctx) {
    // A customer only sees the orders created in this conversation, never the shop's other orders.
    const number = p.number.toUpperCase();
    if (!ctx.state.orders?.[number])
      return { error: 'NOT_FOUND', hint: 'No order with this number in this conversation.' };
    const o = await ctx.core.getOrder(ctx.conversation.vendorId, number, ctx.call);
    rememberAmounts(ctx, o.total);
    return o;
  },
});

const getShopInfo = tool({
  name: 'get_shop_info',
  description:
    'Shop information: delivery (zones and fees), opening hours, pickup address, returns, payment.',
  input: z.strictObject({ topic: z.enum(['delivery', 'hours', 'location', 'returns', 'payment']) }),
  async run(p, ctx) {
    const pr = ctx.profile;
    switch (p.topic) {
      case 'delivery':
        rememberAmounts(ctx, ...pr.delivery.zones.map((z) => z.fee));
        return { zones: pr.delivery.zones, pickup: pr.delivery.pickup };
      case 'hours':
        return { hours: pr.hours };
      case 'location':
        return { pickup: pr.delivery.pickup, store_url: pr.store_url };
      case 'returns':
        return { returns: pr.policies.returns };
      case 'payment':
        return {
          payment: pr.policies.payment,
          help: 'The customer pays by card on a secure Stripe checkout link, which the Pay button of the order card opens.',
        };
    }
  },
});

const handoff = tool({
  name: 'handoff_to_vendor',
  description:
    'Hands over to the vendor: the customer asks for a person, a negotiation goes beyond the limit, a complaint, an order problem, or you do not understand after two tries.',
  input: z.strictObject({
    reason: z.enum(['customer_request', 'negotiation', 'complaint', 'unsure', 'other']),
    summary: z
      .string()
      .min(3)
      .max(500)
      .describe('summary for the vendor, in the language of the shop locale'),
  }),
  async run(p, ctx) {
    ctx.out.handoff = p;
    return {
      ok: true,
      note: 'The vendor has been alerted. Tell the customer the vendor will answer in this chat.',
    };
  },
});

// ---------------------------------------------------------------- vendor assistant

async function resolveProduct(ctx: ToolContext, ref: string) {
  if (UUID_RE.test(ref)) return ctx.core.getProduct(ctx.conversation.vendorId, ref, ctx.call);
  const res = await ctx.core.searchProducts(
    ctx.conversation.vendorId,
    { q: ref, limit: 5 },
    ctx.call,
  );
  if (res.results.length === 0)
    return { error: 'NOT_FOUND', hint: `No product matches « ${ref} ».` } as const;
  if (res.results.length > 1) {
    const exact = res.results.find((r) => r.title.toLowerCase() === ref.toLowerCase());
    if (!exact)
      return {
        error: 'AMBIGUOUS',
        candidates: res.results.map((r) => ({ product_id: r.product_id, title: r.title })),
        hint: 'Ask the vendor which one, or call the tool again with the product_id.',
      } as const;
    return ctx.core.getProduct(ctx.conversation.vendorId, exact.product_id, ctx.call);
  }
  return ctx.core.getProduct(
    ctx.conversation.vendorId,
    (res.results[0] as { product_id: string }).product_id,
    ctx.call,
  );
}

const createProductDraft = tool({
  name: 'create_product_draft',
  description:
    'Creates a product draft from the photos attached to the vendor\'s message and their text ("Add these sneakers at 200, 5 pairs from 40 to 44"). Nothing is published before confirmation.',
  input: z.strictObject({ text: z.string().max(1000).optional() }),
  async run(p, ctx) {
    const extraction = await ctx.extractor.extract({
      imageKeys: ctx.imageKeys,
      text: p.text,
      currency: ctx.profile.currency,
      vendorId: ctx.conversation.vendorId,
      conversationId: ctx.conversation.id,
    });
    const draft = await ctx.core.upsertDraft(
      ctx.conversation.vendorId,
      {
        image_keys: ctx.imageKeys,
        input_text: p.text,
        extracted: toDraftExtracted(extraction),
        questions: extraction.questions,
      },
      ctx.call,
    );
    await ctx.reportDraftUsage(draft.id);
    ctx.state.draftId = draft.id;
    ctx.state.draftAnswers = {};
    rememberAmounts(ctx, extraction.price.value);
    const first = extraction.questions[0];
    if (first)
      ctx.out.quickReplies = first.choices
        .slice(0, 4)
        .map((c, i) => ({ id: `${first.id}:${i}`, label: c }));
    else
      ctx.out.quickReplies = [
        { id: 'draft_confirm', label: label(ctx, CONFIRM) },
        { id: 'draft_edit', label: label(ctx, EDIT) },
      ];
    return { draft, extraction, check_with_vendor: lowConfidenceFields(extraction) };
  },
});

const answerDraftQuestion = tool({
  name: 'answer_draft_question',
  description: 'Records the vendor answer to a question of the draft.',
  input: z.strictObject({
    draft_id: z.uuid(),
    question_id: z.string(),
    answer: z.string().min(1).max(200),
  }),
  async run(p, ctx) {
    const answers = { ...(ctx.state.draftAnswers ?? {}), [p.question_id]: p.answer };
    ctx.state.draftAnswers = answers;
    ctx.out.quickReplies = [
      { id: 'draft_confirm', label: label(ctx, CONFIRM) },
      { id: 'draft_edit', label: label(ctx, EDIT) },
    ];
    return { ok: true, draft_id: p.draft_id, answers };
  },
});

const confirmProductDraft = tool({
  name: 'confirm_product_draft',
  description:
    'Publishes the draft in the catalog. Only after the vendor has confirmed the summary. mode="restock" adds the stock to an existing product (target_product_id).',
  input: z.strictObject({
    draft_id: z.uuid(),
    mode: z.enum(['new', 'restock']),
    target_product_id: z.uuid().optional(),
  }),
  async run(p, ctx) {
    const product = await ctx.core.confirmDraft(
      ctx.conversation.vendorId,
      p.draft_id,
      {
        mode: p.mode,
        target_product_id: p.target_product_id ?? null,
        answers: ctx.state.draftAnswers ?? {},
      },
      ctx.call,
    );
    ctx.state.draftId = undefined;
    ctx.state.draftAnswers = undefined;
    rememberAmounts(ctx, product.price);
    return { product, product_url: `${ctx.profile.store_url}/p/${product.id}` };
  },
});

const adjustStock = tool({
  name: 'adjust_stock',
  description:
    'Changes the stock of a variant ("only 2 left in 42": set_to=2, options {size:"42"}; "+5 in 40": delta=5, reason="restock").',
  input: z.strictObject({
    product_ref: z.string().describe('title or product_id'),
    options: z.record(z.string(), z.string()).optional(),
    set_to: z.number().int().min(0).optional(),
    delta: z.number().int().optional(),
    reason: z.enum(['restock', 'adjustment']),
  }),
  async run(p, ctx) {
    if ((p.set_to === undefined) === (p.delta === undefined))
      return { error: 'VALIDATION_FAILED', hint: 'Give exactly one of set_to and delta.' };
    const product = await resolveProduct(ctx, p.product_ref);
    if ('error' in product) return product;
    const matches = product.variants.filter((v) =>
      Object.entries(p.options ?? {}).every(
        ([k, val]) => v.options[k]?.toLowerCase() === val.toLowerCase(),
      ),
    );
    if (matches.length !== 1)
      return {
        error: matches.length === 0 ? 'NOT_FOUND' : 'AMBIGUOUS',
        variants: product.variants.map((v) => ({ variant_id: v.id, options: v.options })),
        hint: 'Specify the size or the color.',
      };
    const variant = matches[0] as (typeof matches)[number];
    const body =
      p.set_to !== undefined
        ? { set_to: p.set_to, reason: p.reason }
        : { delta: p.delta, reason: p.reason };
    const key = createHash('sha256')
      .update(JSON.stringify([ctx.call.requestId, variant.id, body]))
      .digest('hex')
      .slice(0, 40);
    const adjusted = await ctx.core.adjustStock(
      ctx.conversation.vendorId,
      variant.id,
      body,
      key,
      ctx.call,
    );
    // Stock set to 0 can be undone for 5 minutes (section 8.4).
    if (adjusted.variant.on_hand === 0 && adjusted.movement.delta_on_hand !== 0)
      offerUndo(ctx, {
        kind: 'stock',
        productId: product.id,
        variantId: variant.id,
        title: `${product.title} ${Object.values(variant.options).join(' ')}`.trim(),
        previousOnHand: -adjusted.movement.delta_on_hand,
      });
    return adjusted;
  },
});

export const UNDO_WINDOW_MS = 5 * 60_000;

/** Records how to undo a risky change and offers the « Undo » button. The undo itself runs in code. */
function offerUndo(ctx: ToolContext, action: UndoAction) {
  const id = createHash('sha256')
    .update(JSON.stringify([ctx.call.requestId, action]))
    .digest('hex')
    .slice(0, 12);
  ctx.state.undo = {
    ...action,
    id,
    expiresAt: new Date(Date.now() + UNDO_WINDOW_MS).toISOString(),
  };
  ctx.out.quickReplies = [{ id: `undo:${id}`, label: label(ctx, UNDO) }];
}

const updatePrice = tool({
  name: 'update_price',
  description:
    'Changes the price of a product ("the wax dress is now 170"). The price is in minor units of the shop currency: 170.00 is 17000.',
  input: z.strictObject({ product_ref: z.string(), price: money }),
  async run(p, ctx) {
    const product = await resolveProduct(ctx, p.product_ref);
    if ('error' in product) return product;
    const updated = await ctx.core.updateProduct(
      ctx.conversation.vendorId,
      product.id,
      { price: p.price },
      ctx.call,
    );
    rememberAmounts(ctx, product.price, updated.price);
    const change =
      product.price.amount > 0
        ? Math.abs(p.price.amount - product.price.amount) / product.price.amount
        : 1;
    // A change over 30 % can be undone for 5 minutes (section 8.4).
    if (change > 0.3)
      offerUndo(ctx, {
        kind: 'price',
        productId: product.id,
        title: product.title,
        previous: product.price,
      });
    return { product: updated, previous_price: product.price, large_change: change > 0.3 };
  },
});

const listOrders = tool({
  name: 'list_orders',
  description: 'The vendor\'s orders ("today\'s orders").',
  input: z.strictObject({
    status: z.enum(['pending_payment', 'paid', 'fulfilled', 'cancelled', 'expired']).optional(),
    period: z.enum(['today', '7d']).optional(),
  }),
  async run(p, ctx) {
    const list = await ctx.core.listOrders(ctx.conversation.vendorId, p, ctx.call);
    rememberAmounts(ctx, ...list.data.map((o) => o.total));
    return list;
  },
});

const markFulfilled = tool({
  name: 'mark_fulfilled',
  description: 'Marks a paid order as delivered or shipped ("A7K2 delivered").',
  input: z.strictObject({ number: orderNumber }),
  async run(p, ctx) {
    const o = await ctx.core.fulfillOrder(
      ctx.conversation.vendorId,
      p.number.toUpperCase(),
      ctx.call,
    );
    rememberAmounts(ctx, o.total);
    return o;
  },
});

const getMetrics = tool({
  name: 'get_metrics',
  description: 'Sales and orders over a period ("my sales this week").',
  input: z.strictObject({ period: z.enum(['today', '7d', '30d']) }),
  async run(p, ctx) {
    const m = await ctx.core.getMetrics(ctx.conversation.vendorId, p.period, ctx.call);
    rememberAmounts(ctx, m.revenue);
    return m;
  },
});

const setBotMode = tool({
  name: 'set_bot_mode',
  description: 'Pauses or resumes the sales assistant, for all conversations or a single one.',
  input: z.strictObject({
    scope: z.enum(['all', 'conversation']),
    mode: z.enum(['bot', 'paused']),
    minutes: z.number().int().min(1).max(1440).optional(),
  }),
  async run(p, ctx) {
    if (p.scope === 'conversation')
      return {
        error: 'NOT_SUPPORTED',
        hint: 'For a single conversation, the vendor uses the "Take over" button in the inbox.',
      };
    await ctx.setBotMode(p.scope, p.mode, p.minutes);
    return { ok: true, mode: p.mode, minutes: p.minutes ?? null };
  },
});

export const SALES_TOOLS = [
  searchProducts,
  getProduct,
  quoteCart,
  createOrder,
  getOrderStatus,
  getShopInfo,
  handoff,
];
export const VENDOR_TOOLS = [
  createProductDraft,
  answerDraftQuestion,
  confirmProductDraft,
  adjustStock,
  updatePrice,
  listOrders,
  markFulfilled,
  getMetrics,
  setBotMode,
];

export function toolsFor(role: 'customer' | 'vendor') {
  return role === 'customer' ? SALES_TOOLS : VENDOR_TOOLS;
}

const definitionCache = new Map<string, LlmToolDef[]>();
/** Tool definitions in a fixed order, so the cached prompt prefix never changes between turns. */
export function toolDefinitions(role: 'customer' | 'vendor'): LlmToolDef[] {
  const hit = definitionCache.get(role);
  if (hit) return hit;
  const defs = toolsFor(role).map((t) => {
    const { $schema: _, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>;
    return { name: t.name, description: t.description, inputSchema: schema };
  });
  definitionCache.set(role, defs);
  return defs;
}

/** What the model sees when core refuses (section 7.4, column "Agent"). */
function describeCoreError(err: CoreError, ctx: ToolContext): Record<string, unknown> {
  const p = err.problem ?? {};
  const vendorLang = langOfLocale(ctx.profile.locale);
  switch (err.code) {
    case 'OUT_OF_STOCK':
      return {
        error: err.code,
        available: p.errors,
        hint: 'Suggest another size or color.',
      };
    case 'PRICE_CHANGED':
      return {
        error: err.code,
        new_quote: p.quote,
        hint: 'State the new total and ask the customer to agree again.',
      };
    case 'PAYMENT_UNAVAILABLE':
      ctx.out.handoff = {
        reason: 'payment_unavailable',
        summary: pick(vendorLang, {
          en: `Payment unavailable (${err.code}) during an order.`,
          fr: `Paiement indisponible (${err.code}) pendant une commande.`,
        }),
      };
      return {
        error: err.code,
        hint: 'Apologise: payment is temporarily unavailable and the vendor has been alerted.',
      };
    case 'TOO_MANY_PENDING_ORDERS':
      return {
        error: err.code,
        hint: 'Explain that this customer already has too many orders waiting for payment.',
      };
    case 'VALIDATION_FAILED':
      return {
        error: err.code,
        details: p.errors ?? p.detail,
        hint: 'Ask the customer for the missing information.',
      };
    case 'NOT_FOUND':
      return { error: err.code, hint: 'Not found. Check the reference with the customer.' };
    case 'STORE_PAUSED':
      return { error: err.code, hint: 'The shop is not taking orders at the moment.' };
    case 'ORDERS_NOT_OPEN':
      ctx.out.handoff = {
        reason: 'payment_unavailable',
        summary: pick(vendorLang, {
          en: 'A customer wanted to order, but the shop cannot take payments yet (Stripe payouts are not set up).',
          fr: 'Un client voulait commander, mais la boutique ne peut pas encore encaisser (versements Stripe non configurés).',
        }),
      };
      return {
        error: err.code,
        hint: 'The shop does not take online orders yet. Answer questions, and say that the vendor has been alerted and will contact the customer.',
      };
    default:
      return {
        error: err.code,
        hint: 'Technical error. Promise nothing; offer to hand over to the vendor.',
      };
  }
}
export interface ToolOutcome {
  name: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  result: string;
}

/** Validates the model's input, runs the tool, and returns a JSON string for the model. */
export async function runTool(
  role: 'customer' | 'vendor',
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolOutcome> {
  const spec = toolsFor(role).find((t) => t.name === name);
  if (!spec)
    return { name, arguments: input, ok: false, result: JSON.stringify({ error: 'UNKNOWN_TOOL' }) };
  const parsed = spec.input.safeParse(input);
  if (!parsed.success) {
    return {
      name,
      arguments: input,
      ok: false,
      result: JSON.stringify({
        error: 'INVALID_INPUT',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      }),
    };
  }
  try {
    const result = await spec.run(parsed.data, ctx);
    const failed = typeof result === 'object' && result !== null && 'error' in result;
    return {
      name,
      arguments: input,
      ok: !failed,
      result: JSON.stringify(withDisplay(result, ctx.profile.locale)),
    };
  } catch (err) {
    if (err instanceof CoreError)
      return {
        name,
        arguments: input,
        ok: false,
        result: JSON.stringify(withDisplay(describeCoreError(err, ctx), ctx.profile.locale)),
      };
    throw err;
  }
}
