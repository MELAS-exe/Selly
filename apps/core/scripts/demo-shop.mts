// A demo shop in English: an account (email and password), a shop in USD with delivery zones and a banner, a small
// catalog, and a few orders paid through the fake payment provider. Development only: core must run with
// PAYMENT_PROVIDER=fake (the default), which serves the /api/v1/dev/fake-checkout routes used here.
//
//   pnpm --filter @selly/core exec tsx scripts/demo-shop.mts
//
// Environment: CORE (http://localhost:4000), APP_BASE_URL (http://localhost:3000), DEMO_EMAIL, DEMO_PASSWORD.
// Run it again and it signs in to the shop it made, and adds nothing twice.
const CORE = process.env.CORE ?? 'http://localhost:4000';
const ORIGIN = (process.env.APP_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const EMAIL = process.env.DEMO_EMAIL ?? 'demo-shop@selly.example';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-shop-password';
const SLUG = 'maple-and-co';

let cookie = '';
async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(CORE + path, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const set = res.headers.get('set-cookie');
  if (set?.startsWith('selly_session=')) cookie = set.split(';')[0] as string;
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}
const must = <T extends { status: number; body: unknown }>(what: string, r: T, ok = [200, 201]) => {
  if (!ok.includes(r.status)) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r;
};

const PRODUCTS = [
  {
    title: 'Black wrap dress',
    description: 'Cotton wrap dress, midi length, fully lined.',
    price: 7900,
    variants: ['S', 'M', 'L'].map((size) => ({ options: { size }, on_hand: 6 })),
  },
  {
    title: 'White canvas sneakers',
    description: 'Canvas sneakers with a light rubber sole.',
    price: 9900,
    variants: ['39', '40', '41', '42', '43'].map((size) => ({ options: { size }, on_hand: 4 })),
  },
  {
    title: 'Leather tote',
    description: 'Handmade full-grain leather tote bag with an inner pocket.',
    price: 12900,
    variants: [{ options: { color: 'brown' }, on_hand: 8 }],
  },
  {
    title: 'Linen shirt',
    description: 'Washed linen shirt, light and breathable.',
    price: 5900,
    variants: ['M', 'L', 'XL'].map((size) => ({ options: { size }, on_hand: 5 })),
  },
  {
    title: 'Ceramic mug',
    description: 'Hand-glazed stoneware mug, 350 ml.',
    price: 1800,
    variants: [{ options: {}, on_hand: 25 }],
  },
];

// Account: sign up, or sign in when it exists.
let r = await call('POST', '/api/v1/auth/signup', {
  email: EMAIL,
  password: PASSWORD,
  device_label: 'demo script',
});
if (r.status === 409)
  r = await call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
must('sign in', r);
console.log(`signed in as ${EMAIL}`);

// Shop.
let vendor = r.body.vendor;
if (!vendor) {
  vendor = must(
    'create shop',
    await call('POST', '/api/v1/vendors', {
      display_name: 'Maple & Co',
      slug: SLUG,
      currency: 'USD',
      locale: 'en-US',
      contact_phone_e164: '+14155550123',
    }),
  ).body;
}
const me = must('read shop', await call('GET', '/api/v1/vendors/me')).body;
must(
  'shop settings',
  await call('PATCH', '/api/v1/vendors/me', {
    settings: {
      delivery: {
        zones: [
          { id: 'local', label: 'Local delivery', fee: { amount: 500, currency: 'USD' } },
          { id: 'express', label: 'Express', fee: { amount: 1500, currency: 'USD' } },
        ],
        pickup: { available: true, address_text: '12 Market Street, stall 4' },
      },
      hours: [{ days: 'Mon-Fri', open: '09:00', close: '19:00' }],
      policies: {
        returns: 'Free exchange within 14 days, in original condition.',
        payment: 'Card payments through Stripe Checkout.',
      },
      agent: {
        enabled: true,
        tone: 'friendly',
        negotiation: { mode: 'allow', max_discount_pct: 10 },
      },
      branding: {
        banner: { text: 'Free local delivery on orders over $75' },
        hero: {
          eyebrow: 'Independent goods',
          title: 'Well made, chosen for you.',
          text: 'Clothes, bags and homeware from small makers, shipped in two days.',
          cta: 'See the collection',
        },
      },
    },
  }),
);
console.log(`shop ${me.store_url} (${me.currency})`);

// Catalog: only what is missing.
const have = must('list products', await call('GET', '/api/v1/inventory?limit=100')).body.data as {
  title: string;
}[];
for (const p of PRODUCTS) {
  if (have.some((h) => h.title === p.title)) continue;
  must(
    `create ${p.title}`,
    await call(
      'POST',
      '/api/v1/inventory',
      { ...p, price: { amount: p.price, currency: 'USD' } },
      { 'idempotency-key': crypto.randomUUID() },
    ),
  );
  console.log(`added ${p.title}`);
}

// Orders: three customers, two of them pay on the fake checkout page.
const store = must('storefront', await call('GET', `/api/v1/stores/${SLUG}?limit=20`)).body;
const existing = must('orders', await call('GET', '/api/v1/orders?limit=1')).body.data;
if (existing.length === 0) {
  const customers = [
    ['Maya Brooks', '+14155550111', true],
    ['Noah Rivera', '+14155550112', true],
    ['Lena Fischer', '+442071230113', false],
  ] as const;
  for (const [i, [name, phone, pays]] of customers.entries()) {
    const product = (
      await call(
        'GET',
        `/api/v1/stores/${SLUG}/products/${store.products[i % store.products.length].slug}`,
      )
    ).body;
    const variant = product.variants[0];
    const total = variant.price.amount + 500;
    const order = must(
      `order ${name}`,
      await call(
        'POST',
        '/api/v1/orders',
        {
          store_slug: SLUG,
          channel: 'web',
          customer: { display_name: name, phone_e164: phone },
          items: [{ variant_id: variant.id, quantity: 1 }],
          delivery: { method: 'delivery', zone_id: 'local', address_text: '5 Oak Street' },
          expected_total: { amount: total, currency: 'USD' },
        },
        { 'idempotency-key': crypto.randomUUID() },
      ),
    ).body;
    const token = order.order.public_token as string;
    if (!pays) {
      console.log(`order ${order.order.number} left unpaid`);
      continue;
    }
    const session = must(
      'checkout session',
      await call('POST', `/api/v1/checkout/${token}/session`, undefined),
    ).body;
    const sessionId = String(session.checkout_url).split('/').pop();
    must('pay', await call('POST', `/api/v1/dev/fake-checkout/${sessionId}/pay`));
    console.log(`order ${order.order.number} paid`);
  }
}
console.log('done');
