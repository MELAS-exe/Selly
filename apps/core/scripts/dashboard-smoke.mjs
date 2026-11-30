// Smoke test of the dashboard against a running core: node scripts/dashboard-smoke.mjs http://localhost:4000
// Signs up and creates a shop (on its free trial), adds a product, opens the live stream, sends an agent
// notification and checks that the stream delivers it, then reads the order list and the sales numbers.
const base = process.argv[2] ?? 'http://localhost:4000';
const origin = process.env.APP_BASE_URL ?? 'http://localhost:3000';
const token = process.env.SERVICE_TOKEN_AGENT ?? 'dev-agent-token';
const id = Date.now().toString(36);
let cookie = '';

async function call(method, path, body, extra = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin,
      ...(cookie ? { cookie } : {}),
      ...extra,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const set = res.headers.get('set-cookie');
  if (set?.startsWith('selly_session=')) cookie = set.split(';')[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

await call('POST', '/api/v1/auth/signup', {
  email: `dash-${id}@example.test`,
  password: 'smoke test password',
});
const v = await call('POST', '/api/v1/vendors', { display_name: 'Smoke Dash', slug: `dash-${id}` });
console.log('shop', v.status, v.body.currency, v.body.live_blockers);

const p = await call(
  'POST',
  '/api/v1/inventory',
  {
    title: 'Woven basket',
    price: { amount: 3500, currency: v.body.currency },
    variants: [{ options: {}, on_hand: 3 }],
  },
  { 'idempotency-key': crypto.randomUUID() },
);
console.log('create product', p.status, p.body.code ?? p.body.title);

// Live stream on the new shop, fed by an agent notification.
const ctrl = new AbortController();
const res = await fetch(`${base}/api/v1/vendors/me/events`, {
  headers: { cookie },
  signal: ctrl.signal,
});
console.log('stream', res.status, res.headers.get('content-type'));
const reader = res.body.getReader();
const dec = new TextDecoder();
let text = '';
const read = (async () => {
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
  } catch {}
})();
const n = await call(
  'POST',
  `/internal/v1/vendors/${v.body.id}/notifications`,
  {
    type: 'conversation.handoff',
    conversation_id: crypto.randomUUID(),
    title: 'A customer wants to talk to you',
  },
  { authorization: `Bearer ${token}` },
);
console.log('agent notification', n.status);
// Up to 12 s: past the 10 s fallback poll, for databases where NOTIFY does not cross connections (PGlite socket).
for (let i = 0; i < 120 && !text.includes('conversation.handoff'); i++)
  await new Promise((r) => setTimeout(r, 100));
console.log('stream received:', (text.match(/event: \S+/g) ?? []).join(', ') || 'nothing');
ctrl.abort();
await read;

const orders = await call('GET', '/api/v1/orders');
const metrics = await call('GET', '/api/v1/vendors/dashboard/metrics?period=7d');
console.log(
  'orders',
  orders.status,
  orders.body.data.length,
  '| metrics',
  metrics.status,
  metrics.body.orders,
  metrics.body.revenue,
);
