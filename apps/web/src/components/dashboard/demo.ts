// The demo shop (/app?demo): a small apparel and home goods shop in core's shapes, answered in memory, so the
// dashboard can be shown without a session or a running core. Writes change this memory only, for this tab.

import { ApiError } from '@/lib/browser-api';
import type { PayoutsStatus, PlansResponse } from '@/lib/vendor-types';
import type {
  Category,
  ChatMessage,
  ConversationSummary,
  DashboardMetrics,
  DashboardPeriod,
  Draft,
  SubscriptionPayment,
  SubscriptionView,
  Vendor,
  VendorOrder,
  VendorProduct,
} from './types';

const DAY = 86_400_000;
const now = () => new Date();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** US dollars, in cents: usd(2400) is $24.00. */
const usd = (amount: number) => ({ amount, currency: 'USD' });
let seq = 100;
const id = (p: string) => `${p}-${(seq++).toString(16).padStart(4, '0')}-demo`;

const categories: Category[] = [
  { id: 'cat-bags', name: 'Bags', slug: 'bags', position: 0 },
  { id: 'cat-apparel', name: 'Apparel', slug: 'apparel', position: 1 },
  { id: 'cat-home', name: 'Home', slug: 'home', position: 2 },
  { id: 'cat-acc', name: 'Accessories', slug: 'accessories', position: 3 },
];

function product(
  title: string,
  category_id: string,
  price: number,
  variants: [Record<string, string>, number, number][],
): VendorProduct {
  return {
    id: id('prod'),
    title,
    description: '',
    category_id,
    price: usd(price),
    status: 'active',
    images: [],
    variants: variants.map(([options, on_hand, reserved]) => ({
      id: id('var'),
      sku: null,
      options,
      price_override: null,
      on_hand,
      reserved,
      available: on_hand - reserved,
    })),
    created_at: ago(20 * DAY),
    updated_at: ago(2 * DAY),
  };
}

const products: VendorProduct[] = [
  product('Linen Tote Bag', 'cat-bags', 2400, [[{ color: 'natural' }, 10, 2]]),
  product('Merino Crew Sweater', 'cat-apparel', 8900, [
    [{ size: 'S' }, 6, 1],
    [{ size: 'M' }, 9, 2],
    [{ size: 'L' }, 4, 0],
  ]),
  product('Waffle Bath Towel Set', 'cat-home', 3800, [
    [{ color: 'sand' }, 3, 1],
    [{ color: 'slate' }, 2, 0],
  ]),
  product('Soy Candle, Cedar', 'cat-home', 1800, [[{}, 7, 0]]),
  product('Canvas Cap', 'cat-acc', 2200, [[{}, 15, 0]]),
];
const [tote, sweater, towels, candle] = products as [
  VendorProduct,
  VendorProduct,
  VendorProduct,
  VendorProduct,
];

function order(
  number: string,
  name: string,
  email: string,
  p: VendorProduct,
  options: Record<string, string>,
  status: VendorOrder['status'],
  createdAgo: number,
  address: string,
): VendorOrder {
  const total = p.price.amount;
  const created = ago(createdAgo);
  return {
    id: id('ord'),
    number,
    status,
    attention: null,
    channel: 'web',
    customer: { display_name: name, phone_e164: null, email },
    items: [{ title: p.title, options, quantity: 1, unit_price: p.price }],
    subtotal: usd(total),
    delivery_fee: usd(0),
    discount: usd(0),
    total: usd(total),
    delivery: { method: 'delivery', zone_id: null, address_text: address, note: null },
    conversation_id: null,
    expires_at: new Date(Date.parse(created) + 30 * 60_000).toISOString(),
    paid_at:
      status === 'pending_payment'
        ? null
        : new Date(Date.parse(created) + 3 * 60_000).toISOString(),
    fulfilled_at: status === 'fulfilled' ? ago(createdAgo - 3 * 3600_000) : null,
    cancelled_at: null,
    cancel_reason: null,
    created_at: created,
  };
}

const orders: VendorOrder[] = [
  order(
    'K7Q2',
    'Emma Carter',
    'emma.carter@example.com',
    tote,
    { color: 'natural' },
    'pending_payment',
    4 * 60_000,
    '214 Alder Street, Portland, OR',
  ),
  order(
    'H3M9',
    'Liam Nguyen',
    'liam.nguyen@example.com',
    sweater,
    { size: 'M' },
    'paid',
    70 * 60_000,
    '58 Harbor Road, Boston, MA',
  ),
  order(
    'B8D4',
    'Olivia Brooks',
    'olivia.brooks@example.com',
    towels,
    { color: 'sand' },
    'paid',
    26 * 3600_000,
    '9 Elm Court, Austin, TX',
  ),
  order(
    'T2W6',
    'Noah Patel',
    'noah.patel@example.com',
    candle,
    {},
    'fulfilled',
    30 * 3600_000,
    '1402 Lake View Drive, Chicago, IL',
  ),
];

const conversations: (ConversationSummary & { messages: ChatMessage[] })[] = [];
function conversation(
  label: string,
  mode: ConversationSummary['mode'],
  unread: number,
  lines: [ChatMessage['author'], string, number][],
) {
  const cid = id('conv');
  const messages: ChatMessage[] = lines.map(([author, text, minutesAgo]) => ({
    id: id('msg'),
    conversation_id: cid,
    author,
    author_label: author === 'vendor' ? 'Jordan' : null,
    kind: 'text',
    text,
    cards: [],
    quick_replies: [],
    media_key: null,
    client_message_id: null,
    status: 'processed',
    created_at: ago(minutesAgo * 60_000),
  }));
  const last = messages.at(-1) as ChatMessage;
  conversations.push({
    id: cid,
    channel: 'web',
    customer_label: label,
    mode,
    human_until: mode === 'human' ? new Date(Date.now() + 25 * 60_000).toISOString() : null,
    unread_count: unread,
    order_number: null,
    last_message: { author: last.author, text: last.text, created_at: last.created_at },
    created_at: messages[0]?.created_at ?? last.created_at,
    messages,
  });
}
conversation('Emma Carter', 'human', 1, [
  ['customer', 'Hi, is the linen tote still available?', 5],
  ['agent', 'Hi Emma! Yes, 8 are left. The Linen Tote Bag is $24.00.', 4],
  ['customer', 'Can I pick it up tomorrow at the studio?', 2],
  ['system', 'The assistant handed the conversation over to the vendor.', 2],
]);
conversation('Liam Nguyen', 'bot', 0, [
  ['customer', 'Do you have the merino sweater in medium?', 75],
  ['agent', 'Yes, size M is in stock at $89.00.', 74],
  ['customer', 'Great, just paid.', 69],
]);
conversation('Sofia Reyes', 'bot', 0, [
  ['customer', 'Do you ship to Canada?', 22 * 60],
  [
    'agent',
    'For now we ship within the US only. Standard delivery takes 3 to 5 business days.',
    22 * 60 - 1,
  ],
]);

const drafts: Draft[] = [
  {
    id: id('draft'),
    status: 'needs_review',
    source: 'dashboard',
    image_keys: ['demo/mugs.jpg'],
    input_text: 'Stoneware mug set, 32 dollars, speckled white and charcoal',
    extracted: {
      title: { value: 'Stoneware Mug Set', confidence: 0.88, from: 'image' },
      description: {
        value: 'Set of two hand-glazed stoneware mugs.',
        confidence: 0.7,
        from: 'image',
      },
      category: { value: 'Home', confidence: 0.92, from: 'image' },
      price: { value: usd(3200), confidence: 0.98, from: 'text' },
      variants: ['speckled white', 'charcoal'].map((color) => ({ options: { color } })),
    },
    questions: [
      {
        id: 'stock_split',
        text: 'How many sets of each color?',
        choices: ['1 of each', '2 of each', '5 in total'],
      },
    ],
    matches: [],
    created_at: ago(3 * 3600_000),
    confirmed_at: null,
  },
  {
    id: id('draft'),
    status: 'needs_review',
    source: 'assistant',
    image_keys: ['demo/bag.jpg'],
    input_text: null,
    extracted: {
      title: { value: 'Woven Crossbody Bag', confidence: 0.64, from: 'image' },
      category: { value: 'Bags', confidence: 0.8, from: 'image' },
      price: { value: usd(4500), confidence: 0.55, from: 'price_tag' },
      variants: [{ options: {}, on_hand: 3 }],
    },
    questions: [],
    matches: [{ product_id: tote.id, title: tote.title, similarity: 0.42 }],
    created_at: ago(28 * 3600_000),
    confirmed_at: null,
  },
];

let payouts: PayoutsStatus = {
  status: 'active',
  charges_enabled: true,
  payouts_enabled: true,
  requirements_due: [],
};

const plans: PlansResponse = {
  data: (
    [
      ['starter', 'Starter', 900, 30, 300, 10],
      ['pro', 'Pro', 2900, 200, 1500, 100],
      ['business', 'Business', 7900, 1000, 6000, 500],
    ] as const
  ).map(([pid, name, monthly, products, turns, drafts]) => ({
    id: pid,
    name,
    monthly_price: usd(monthly),
    periods: [
      { months: 1 as const, price: usd(monthly), discount_pct: 0 },
      { months: 3 as const, price: usd(Math.round((monthly * 3 * 95) / 100)), discount_pct: 5 },
      { months: 12 as const, price: usd(monthly * 10), discount_pct: 17 },
    ],
    limits: {
      products,
      agent_turns_per_month: turns,
      drafts_per_month: drafts,
      voice_notes: pid !== 'starter',
      email_alerts: pid !== 'starter',
      powered_by_badge: pid === 'starter',
      embed_widget: pid === 'business',
      support:
        pid === 'starter' ? 'help_pages' : pid === 'pro' ? 'two_working_days' : 'one_working_day',
    },
  })),
  trial: { plan_id: 'pro', days: 14 },
  grace_days: 7,
};

const payments: SubscriptionPayment[] = [
  {
    id: 'inv-0001-demo',
    status: 'paid',
    plan_id: 'pro',
    months: 1,
    list_price: usd(2900),
    amount: usd(2900),
    created_at: ago(18 * DAY),
    paid_at: ago(18 * DAY),
    covers: { from: ago(18 * DAY), to: new Date(Date.now() + 12 * DAY).toISOString() },
    invoice_url: 'https://invoice.stripe.com/i/demo',
    invoice_pdf: 'https://pay.stripe.com/invoice/demo/pdf',
  },
];
const assistant: ChatMessage[] = [];
const sessions = [
  {
    id: 'sess-1',
    device_label: 'Chrome on Android',
    created_at: ago(9 * DAY),
    last_seen_at: ago(60_000),
    current: true,
  },
  {
    id: 'sess-2',
    device_label: 'Safari on Mac',
    created_at: ago(20 * DAY),
    last_seen_at: ago(3 * DAY),
    current: false,
  },
];

/** What the demo vendor changed in Settings, merged over the defaults (settings one level deep, like core). */
let vendorPatch: {
  display_name?: string;
  contact_phone_e164?: string | null;
  locale?: string;
  settings?: Record<string, unknown>;
} = {};

function vendor(): Vendor {
  const active = payouts.status === 'active';
  const base: Vendor = {
    id: 'vendor-demo',
    display_name: 'Maple & Thread',
    slug: 'maple-and-thread',
    contact_phone_e164: '+14155550123',
    currency: 'USD',
    currency_locked: true,
    locale: 'en-US',
    status: 'active',
    store_url: 'https://selly.app/s/maple-and-thread',
    live: true,
    accepting_orders: active,
    live_blockers: active ? [] : ['payouts_missing'],
    created_at: ago(40 * DAY),
    settings: {
      agent: { enabled: true, tone: 'friendly' },
      alerts: { web_push: true },
    },
  };
  return {
    ...base,
    ...(vendorPatch.display_name ? { display_name: vendorPatch.display_name } : {}),
    ...(vendorPatch.locale ? { locale: vendorPatch.locale } : {}),
    ...(vendorPatch.contact_phone_e164 !== undefined
      ? { contact_phone_e164: vendorPatch.contact_phone_e164 }
      : {}),
    settings: { ...base.settings, ...(vendorPatch.settings as Partial<Vendor['settings']>) },
  };
}

function subscription(): SubscriptionView {
  const pro = plans.data[1] as PlansResponse['data'][number];
  const productCount = products.filter((p) => p.status !== 'archived').length;
  return {
    subscription: {
      plan_id: 'pro',
      status: 'active',
      trial: false,
      managed: true,
      billing_months: 1,
      cancel_at_period_end: false,
      current_period_start: ago(18 * DAY),
      current_period_end: new Date(Date.now() + 12 * DAY).toISOString(),
      grace_ends_at: null,
    },
    plan: pro,
    usage: {
      products: { used: productCount, limit: 200, remaining: 200 - productCount },
      agent_turns: { used: 188, limit: 1500, remaining: 1312 },
      drafts: { used: 9, limit: 100, remaining: 91 },
    },
    actions: ['manage'],
  };
}

/** A smooth, plausible week of sales ending today. Amounts are cents. */
function metrics(period: DashboardPeriod): DashboardMetrics {
  const today = new Date(Date.UTC(now().getUTCFullYear(), now().getUTCMonth(), now().getUTCDate()));
  const series: DashboardMetrics['series'] = [];
  if (period === 'year') {
    for (let m = 0; m <= today.getUTCMonth(); m++) {
      const orders = 18 + Math.round(10 * Math.sin(m / 1.7) + m * 2.5);
      series.push({
        date: new Date(Date.UTC(today.getUTCFullYear(), m, 1)).toISOString().slice(0, 10),
        orders,
        revenue: orders * 4_200,
      });
    }
  } else {
    const days = period === 'today' ? 1 : period === '7d' ? 7 : 30;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * DAY);
      const orders =
        1 + Math.round(1.5 + Math.sin((d.getTime() / DAY) * 1.3) * 1.2 + (days - i) / days);
      series.push({
        date: d.toISOString().slice(0, 10),
        orders,
        revenue: orders * 3_850 + (i % 3) * 700,
      });
    }
  }
  const revenue = series.reduce((n, s) => n + s.revenue, 0);
  return {
    period,
    orders: {
      created: series.reduce((n, s) => n + s.orders, 0) + 2,
      paid: series.reduce((n, s) => n + s.orders, 0),
      fulfilled: series.reduce((n, s) => n + s.orders, 0) - 2,
      pending: orders.filter((o) => o.status === 'pending_payment').length,
      expired: 1,
    },
    revenue: usd(revenue),
    revenue_previous: usd(Math.round(revenue / 1.124)),
    low_stock: products.flatMap((p) =>
      p.variants
        .filter((v) => v.available <= 3)
        .map((v) => ({
          variant_id: v.id,
          title: p.title,
          options: v.options,
          available: v.available,
        })),
    ),
    chats_waiting: conversations.filter((c) => c.mode === 'human').length,
    agent_turns: 188,
    series,
  };
}

function problem(status: number, code: string, detail: string): never {
  throw new ApiError({ type: 'about:blank', title: detail, status, code, detail });
}

function findVariant(variantId: string) {
  for (const p of products) {
    const v = p.variants.find((x) => x.id === variantId);
    if (v) return { p, v };
  }
  return problem(404, 'NOT_FOUND', 'Variant not found.');
}

/** Answers like core, from memory. A short delay keeps loading states honest. */
export async function demoRequest<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  await new Promise((r) => setTimeout(r, 120));
  const method = init.method ?? 'GET';
  const body = (init.body ?? {}) as Record<string, unknown>;
  const url = new URL(path, 'http://demo');
  const p = url.pathname;
  const q = url.searchParams;
  const m = (re: RegExp) => re.exec(p);
  let r: RegExpExecArray | null;
  const ok = (v: unknown) => structuredClone(v) as T;

  if (method === 'GET') {
    if (p === '/vendors/me') return ok(vendor());
    if (p === '/auth/me')
      return ok({
        session: {
          id: 'sess-1',
          created_at: ago(9 * DAY),
          expires_at: new Date(Date.now() + 20 * DAY).toISOString(),
          step_up_expires_at: null,
        },
        account: { id: 'account-demo', email: 'jordan@maple-and-thread.example' },
        vendor: {
          id: 'vendor-demo',
          display_name: 'Maple & Thread',
          slug: 'maple-and-thread',
          status: 'active',
        },
      });
    if (p === '/vendors/dashboard/metrics')
      return ok(metrics((q.get('period') as DashboardPeriod) ?? 'today'));
    if (p === '/orders') {
      const status = q.get('status');
      return ok({ data: orders.filter((o) => !status || o.status === status), next_cursor: null });
    }
    if ((r = m(/^\/orders\/([^/]+)$/))) {
      const o = orders.find((x) => x.id === r?.[1]);
      return o ? ok(o) : problem(404, 'NOT_FOUND', 'Order not found.');
    }
    if (p === '/conversations') {
      return ok({
        data: conversations.map(({ messages: _m, ...c }) => c),
        next_cursor: null,
      });
    }
    if ((r = m(/^\/conversations\/([^/]+)\/messages$/))) {
      const c = conversations.find((x) => x.id === r?.[1]);
      if (!c) return problem(404, 'NOT_FOUND', 'Conversation not found.');
      c.unread_count = 0;
      return ok({ data: c.messages, next_cursor: null });
    }
    if (p === '/inventory') {
      const text = (q.get('q') ?? '').toLowerCase();
      return ok({
        data: products.filter(
          (x) => x.status !== 'archived' && x.title.toLowerCase().includes(text),
        ),
        next_cursor: null,
      });
    }
    if (p === '/vendors/me/categories') return ok({ data: categories });
    if (p === '/inventory/drafts') {
      const status = q.get('status');
      return ok({ data: drafts.filter((d) => !status || d.status === status), next_cursor: null });
    }
    if (p === '/vendors/me/payouts') return ok(payouts);
    if (p === '/vendors/me/subscription') return ok(subscription());
    if (p === '/vendors/me/subscription/payments') return ok({ data: payments, next_cursor: null });
    if (p === '/plans') return ok(plans);
  }

  if (p === '/vendors/me/payouts/onboarding' && method === 'POST') {
    payouts = {
      status: 'active',
      charges_enabled: true,
      payouts_enabled: true,
      requirements_due: [],
    };
    return ok({ url: '/app/payouts' });
  }
  if (p === '/vendors/me/payouts/dashboard-link' && method === 'POST')
    return ok({ url: '/app/payouts' });
  if (p === '/auth/step-up' && method === 'POST')
    return ok({
      session: {
        id: 'sess-1',
        created_at: ago(9 * DAY),
        expires_at: new Date(Date.now() + 20 * DAY).toISOString(),
        step_up_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    });
  if (p === '/auth/password/change' && method === 'POST') return ok(undefined);
  if ((r = m(/^\/orders\/([^/]+)\/fulfill$/))) {
    const o = orders.find((x) => x.id === r?.[1]);
    if (!o) return problem(404, 'NOT_FOUND', 'Order not found.');
    if (o.status !== 'paid')
      return problem(422, 'VALIDATION_FAILED', 'Only a paid order can be shipped.');
    o.status = 'fulfilled';
    o.fulfilled_at = new Date().toISOString();
    return ok(o);
  }
  if ((r = m(/^\/orders\/([^/]+)\/cancel$/))) {
    const o = orders.find((x) => x.id === r?.[1]);
    if (!o) return problem(404, 'NOT_FOUND', 'Order not found.');
    o.status = 'cancelled';
    o.cancelled_at = new Date().toISOString();
    o.cancel_reason = String(body.reason ?? '');
    return ok(o);
  }
  if ((r = m(/^\/conversations\/([^/]+)\/messages$/))) {
    const c = conversations.find((x) => x.id === r?.[1]);
    if (!c) return problem(404, 'NOT_FOUND', 'Conversation not found.');
    const msg: ChatMessage = {
      id: id('msg'),
      conversation_id: c.id,
      author: 'vendor',
      author_label: 'Jordan',
      kind: 'text',
      text: String(body.text ?? ''),
      cards: [],
      quick_replies: [],
      media_key: null,
      client_message_id: null,
      status: 'accepted',
      created_at: new Date().toISOString(),
    };
    c.messages.push(msg);
    c.mode = 'human';
    c.human_until = new Date(Date.now() + 30 * 60_000).toISOString();
    c.last_message = { author: 'vendor', text: msg.text, created_at: msg.created_at };
    return ok(msg);
  }
  if ((r = m(/^\/conversations\/([^/]+)\/mode$/))) {
    const c = conversations.find((x) => x.id === r?.[1]);
    if (!c) return problem(404, 'NOT_FOUND', 'Conversation not found.');
    c.mode = body.mode as ConversationSummary['mode'];
    c.human_until = c.mode === 'human' ? new Date(Date.now() + 30 * 60_000).toISOString() : null;
    return ok({ id: c.id, mode: c.mode, human_until: c.human_until });
  }
  if ((r = m(/^\/inventory\/variants\/([^/]+)\/adjustments$/))) {
    const { v } = findVariant(r[1] as string);
    const next =
      typeof body.set_to === 'number' ? body.set_to : v.on_hand + Number(body.delta ?? 0);
    if (next < v.reserved)
      return problem(
        422,
        'VALIDATION_FAILED',
        'Stock cannot go below the items held by pending orders.',
      );
    v.on_hand = next;
    v.available = v.on_hand - v.reserved;
    return ok({ variant: v });
  }
  if (p === '/inventory' && method === 'POST') {
    const variants =
      (body.variants as { options: Record<string, string>; on_hand: number }[]) ?? [];
    const created = product(
      String(body.title),
      String(body.category_id ?? ''),
      (body.price as { amount: number }).amount,
      variants.map((x) => [x.options, x.on_hand, 0]),
    );
    created.category_id = (body.category_id as string) ?? null;
    created.description = String(body.description ?? '');
    products.unshift(created);
    return ok(created);
  }
  if ((r = m(/^\/inventory\/([^/]+)$/)) && method === 'PATCH') {
    const prod = products.find((x) => x.id === r?.[1]);
    if (!prod) return problem(404, 'NOT_FOUND', 'Product not found.');
    Object.assign(prod, body);
    return ok(prod);
  }
  if ((r = m(/^\/inventory\/drafts\/([^/]+)\/(confirm|discard)$/))) {
    const d = drafts.find((x) => x.id === r?.[1]);
    if (!d) return problem(404, 'NOT_FOUND', 'Draft not found.');
    if (r[2] === 'discard') {
      d.status = 'discarded';
      return ok(d);
    }
    const edits = (body.edits ?? {}) as Record<string, unknown>;
    const title = String(edits.title ?? d.extracted?.title?.value ?? 'Product');
    const price =
      (edits.price as { amount: number } | undefined) ?? d.extracted?.price?.value ?? usd(0);
    const variants =
      (edits.variants as { options: Record<string, string>; stock: number }[] | undefined) ?? [];
    if (body.mode === 'restock' && body.target_product_id) {
      const target = products.find((x) => x.id === body.target_product_id);
      const first = target?.variants[0];
      if (first) {
        first.on_hand += variants.reduce((n, v) => n + (v.stock ?? 0), 0);
        first.available = first.on_hand - first.reserved;
      }
    } else {
      const cat = categories.find(
        (c) => c.name === (edits.category ?? d.extracted?.category?.value),
      );
      products.unshift(
        product(
          title,
          cat?.id ?? '',
          price.amount,
          (variants.length ? variants : [{ options: {}, stock: 1 }]).map((v) => [
            v.options,
            v.stock ?? 0,
            0,
          ]),
        ),
      );
    }
    d.status = 'confirmed';
    d.confirmed_at = new Date().toISOString();
    return ok(products[0]);
  }
  if (p === '/inventory/restock-ai' || p === '/media/uploads') {
    return problem(422, 'VALIDATION_FAILED', 'Adding from a photo is not available in the demo.');
  }
  if (p === '/vendors/me/subscription/checkout' && method === 'POST') {
    const plan = plans.data.find((x) => x.id === body.plan_id);
    const period = plan?.periods.find((x) => x.months === body.months);
    if (!plan || !period) return problem(422, 'VALIDATION_FAILED', 'Unknown plan.');
    // The demo "pays" at once: the page returns with a new paid invoice, like after Stripe Checkout.
    const now = new Date().toISOString();
    payments.unshift({
      id: id('inv'),
      status: 'paid',
      plan_id: plan.id,
      months: period.months,
      list_price: period.price,
      amount: period.price,
      created_at: now,
      paid_at: now,
      covers: {
        from: now,
        to: new Date(Date.now() + period.months * 30 * DAY).toISOString(),
      },
      invoice_url: 'https://invoice.stripe.com/i/demo',
      invoice_pdf: 'https://pay.stripe.com/invoice/demo/pdf',
    });
    return ok({ checkout_url: '/app/billing?paid=1' });
  }
  if (p === '/vendors/me/subscription/portal' && method === 'POST') {
    return ok({ url: '/app/billing' });
  }
  if (p === '/vendors/me' && method === 'PATCH') {
    const { settings, ...rest } = body as typeof vendorPatch;
    vendorPatch = { ...vendorPatch, ...rest, settings: { ...vendorPatch.settings, ...settings } };
    return ok(vendor());
  }
  if (p === '/vendors/me/categories' && method === 'POST') {
    const name = String(body.name ?? '');
    const c = { id: id('cat'), name, slug: name.toLowerCase(), position: categories.length };
    categories.push(c);
    return ok(c);
  }
  if ((r = m(/^\/vendors\/me\/categories\/([^/]+)$/)) && method === 'DELETE') {
    const i = categories.findIndex((c) => c.id === r?.[1]);
    if (i >= 0) categories.splice(i, 1);
    for (const prod of products) if (prod.category_id === r[1]) prod.category_id = null;
    return ok({});
  }
  if (p === '/vendors/me/subscription/trial') return ok(subscription());
  if (p === '/assistant/messages' && method === 'GET')
    return ok({ data: assistant, next_cursor: null });
  if (p === '/assistant/messages' && method === 'POST') {
    const say = (author: ChatMessage['author'], text: string): ChatMessage => ({
      id: id('msg'),
      conversation_id: 'assistant-demo',
      author,
      author_label: null,
      kind: 'text',
      text,
      cards: [],
      quick_replies: [],
      media_key: null,
      client_message_id: null,
      status: 'processed',
      created_at: new Date().toISOString(),
    });
    const message = say('vendor', String(body.text ?? body.quick_reply_id ?? ''));
    const paidCount = orders.filter((o) => o.status === 'paid' || o.status === 'fulfilled').length;
    const reply = say(
      'agent',
      `In the demo I do not change anything. For your information: ${paidCount} paid orders and ${products.length} products in the catalog.`,
    );
    assistant.push(message, reply);
    return ok({ message, reply });
  }
  if (p === '/auth/sessions' && method === 'GET')
    return ok({
      data: sessions,
    });
  if ((r = m(/^\/auth\/sessions\/([^/]+)$/)) && method === 'DELETE') {
    const i = sessions.findIndex((s) => s.id === r?.[1]);
    if (i >= 0) sessions.splice(i, 1);
    return ok({});
  }
  if (p === '/auth/logout') return ok({});
  return problem(404, 'NOT_FOUND', `No demo data for ${method} ${p}.`);
}
