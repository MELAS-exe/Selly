// End to end against a running stack: real PostgreSQL and two core processes, with PAYMENT_PROVIDER=fake. Shows that
// a session made on one process is valid on the other, that a payment settled on one reaches the checkout stream of
// the other (LISTEN/NOTIFY), and that email and password sign-in works across both.
//
//   pnpm --filter @selly/core exec tsx scripts/stack-e2e.mts
//
// Environment (defaults match the local e2e stack):
//   CORE_A, CORE_B     the two core processes (http://localhost:4000, http://localhost:4001)
//   SERVICE_TOKEN      the agent's service token
const A = process.env.CORE_A ?? 'http://localhost:4000';
const B = process.env.CORE_B ?? 'http://localhost:4001';
const ORIGIN = 'http://localhost:3000';
const TOKEN = process.env.SERVICE_TOKEN ?? 'dev-agent-token';

let failed = 0;
function check(step: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${step}${detail ? `: ${detail}` : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let cookie = '';
async function call(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      origin: ORIGIN,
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

const id = Date.now().toString(36);
const email = `e2e-${id}@example.test`;
const password = 'e2e test password';
const slug = `e2e-${id}`;

// Sign up on A; the session works on B.
const up = await call(A, 'POST', '/api/v1/auth/signup', { email, password });
check('sign up on A', up.status === 201, email);
check(
  'session known to B',
  (await call(B, 'GET', '/api/v1/auth/me')).body?.account?.email === email,
);

const shop = await call(B, 'POST', '/api/v1/vendors', {
  display_name: 'E2E Shop',
  slug,
  currency: 'USD',
});
check(
  'create shop on B',
  shop.status === 201,
  `blockers ${JSON.stringify(shop.body.live_blockers)}`,
);
await call(A, 'PATCH', '/api/v1/vendors/me', {
  settings: { delivery: { zones: [], pickup: { available: true, address_text: 'Counter' } } },
});

const product = await call(
  A,
  'POST',
  '/api/v1/inventory',
  {
    title: 'E2E mug',
    price: { amount: 1500, currency: 'USD' },
    variants: [{ options: {}, on_hand: 5 }],
  },
  { 'idempotency-key': crypto.randomUUID() },
);
check('create product', product.status === 201, product.body.code ?? '');
const store = await call(B, 'GET', `/api/v1/stores/${slug}`);
check('catalog readable on B', store.body.products?.length === 1);
const variantId = (
  await call(B, 'GET', `/api/v1/stores/${slug}/products/${store.body.products[0].slug}`)
).body.variants[0].id;

// Order on A, checkout session on B, payment on A.
const order = await call(
  A,
  'POST',
  '/api/v1/orders',
  {
    store_slug: slug,
    channel: 'web',
    customer: { display_name: 'E2E Customer', phone_e164: '+14155550199' },
    items: [{ variant_id: variantId, quantity: 1 }],
    delivery: { method: 'pickup' },
    expected_total: { amount: 1500, currency: 'USD' },
  },
  { 'idempotency-key': crypto.randomUUID() },
);
check('order on A', order.status === 201, order.body.code ?? order.body.order?.number);
const token = order.body.order.public_token as string;

const ctrl = new AbortController();
let text = '';
void fetch(`${B}/api/v1/checkout/${token}/events`, { signal: ctrl.signal }).then(async (res) => {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
  } catch {}
});

const session = await call(B, 'POST', `/api/v1/checkout/${token}/session`);
check('checkout session on B', session.status === 201, session.body.checkout_url);
const sessionId = String(session.body.checkout_url).split('/').pop();
check(
  'same session again',
  (await call(A, 'POST', `/api/v1/checkout/${token}/session`)).body.payment_id ===
    session.body.payment_id,
);

const paid = await call(A, 'POST', `/api/v1/dev/fake-checkout/${sessionId}/pay`);
check('payment settled on A', paid.body.result === 'settled', paid.body.result);
for (let i = 0; i < 60 && !text.includes('"status":"paid"'); i++) await sleep(250);
check('B stream shows paid', text.includes('"status":"paid"'));
ctrl.abort();
check(
  'order paid for the agent',
  (
    await call(
      B,
      'GET',
      `/internal/v1/vendors/${shop.body.id}/orders/${order.body.order.number}`,
      undefined,
      { authorization: `Bearer ${TOKEN}` },
    )
  ).body.status === 'paid',
);

// A password reset link is mailed (EMAIL_PROVIDER=log prints it in core's log).
check(
  'reset request answers 202',
  (await call(B, 'POST', '/api/v1/auth/password/forgot', { email })).status === 202,
);

// Sign out on B, sign in on A.
check('logout on B', (await call(B, 'POST', '/api/v1/auth/logout')).status === 204);
check('A refuses the old session', (await call(A, 'GET', '/api/v1/auth/me')).status === 401);
check(
  'sign in on A',
  (await call(A, 'POST', '/api/v1/auth/login', { email, password })).status === 200,
);

console.log(failed === 0 ? 'all steps passed' : `${failed} step(s) failed`);
process.exit(failed === 0 ? 0 : 1);
