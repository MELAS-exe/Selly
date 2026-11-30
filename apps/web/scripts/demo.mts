// Local demo of the vendor dashboard, with the fake payment provider and no real Stripe account.
//
//   pnpm --filter @selly/web demo
//
// Needs: `pnpm infra:up` (PostgreSQL), and core running with PAYMENT_PROVIDER=fake (the default) and the demo shop
// seeded (SEED_DEMO=true). The vendor signs in with an email and a password: DEMO_EMAIL and DEMO_PASSWORD (local
// .env only), the account core's seed creates for the demo shop.
//
// What it does: listens on http://localhost:4310 and plays the customer and the vendor on demand:
//      POST /order   a customer orders the first product in stock and gets the Stripe Checkout URL (with the fake
//                    provider, that URL is a page that pays the order)
//      POST /chat?text=...&text=...   a customer opens a chat on the shop and writes (one message per text)
//      POST /photos  dresses the demo shop: photos on its products, two more products (as the vendor, via the API)
//      POST /draft   finishes the shop's latest photo draft as the agent would (stand-in while the demo LLM
//                    cannot read photos), through core's internal API and the dev service token
// Stop with Ctrl+C.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const CORE = process.env.CORE_URL ?? 'http://localhost:4000';
const AGENT = process.env.AGENT_URL ?? 'http://localhost:4100';
const SLUG = process.env.DEMO_SLUG ?? 'maple-and-thread';
const EMAIL = process.env.DEMO_EMAIL ?? 'demo@selly.example';
const PASSWORD = process.env.DEMO_PASSWORD ?? '';
const PORT = Number(process.env.DEMO_PORT ?? 4310);
const ORIGIN = process.env.APP_BASE_URL ?? 'http://localhost:3000';

function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'selly', '-d', 'selly', '-tAc', sql],
    { cwd: root, encoding: 'utf8' },
  ).trim();
}

const vendorId = psql(`select id from core.vendors where slug = '${SLUG.replace(/'/g, "''")}'`);
if (!vendorId) throw new Error(`No shop "${SLUG}". Start core once with SEED_DEMO=true.`);
console.log(`Demo shop: ${SLUG} (${vendorId})`);

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(CORE + path, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as T;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

type StoreProducts = {
  products: { slug: string; availability: string }[];
};
type ProductDetail = {
  variants: { id: string; options: Record<string, string>; availability: string }[];
};
type Quote = { total: { amount: number; currency: string } };
type Created = { order: { number: string }; checkout_url: string };

/** A customer orders the first product that is in stock, then asks for the Stripe Checkout session. */
async function order() {
  const store = await call<StoreProducts>('GET', `/api/v1/stores/${SLUG}`);
  const listed = store.products.find((p) => p.availability !== 'out_of_stock');
  if (!listed) throw new Error('Nothing is in stock.');
  const product = await call<ProductDetail>(
    'GET',
    `/api/v1/stores/${SLUG}/products/${listed.slug}`,
  );
  const variant = product.variants.find((v) => v.availability !== 'out_of_stock');
  if (!variant) throw new Error('No variant is in stock.');
  const items = [{ variant_id: variant.id, quantity: 1 }];
  const delivery = { method: 'pickup' as const };
  const quote = await call<Quote>('POST', `/api/v1/stores/${SLUG}/cart-quotes`, {
    items,
    delivery,
  });
  const created = await call<Created>(
    'POST',
    '/api/v1/orders',
    {
      store_slug: SLUG,
      channel: 'web',
      customer: { display_name: 'Casey Morgan', email: 'casey.morgan@example.com' },
      items,
      delivery,
      expected_total: quote.total,
    },
    { 'idempotency-key': randomUUID() },
  );
  console.log(`Order ${created.order.number} created: ${created.checkout_url}`);
  return created;
}

const SERVICE_TOKEN = process.env.SERVICE_TOKEN_AGENT ?? 'dev-agent-token';

/** What the vision model would have extracted from a photo of canvas sneakers. */
async function completeDraft() {
  const row = psql(
    `select id, coalesce(input_text, ''), array_to_string(image_keys, ',') from core.product_drafts where vendor_id = '${vendorId}' and status in ('processing', 'needs_review') order by created_at desc limit 1`,
  );
  if (!row) throw new Error('No photo draft is processing. Add one from the Catalog first.');
  const [draftId, inputText, keys] = row.split('|');
  const res = await fetch(`${CORE}/internal/v1/vendors/${vendorId}/product-drafts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_TOKEN}` },
    body: JSON.stringify({
      draft_id: draftId,
      image_keys: (keys ?? '').split(',').filter(Boolean),
      input_text: inputText,
      extracted: {
        title: { value: 'Green canvas sneakers', confidence: 0.84, from: 'image' },
        description: {
          value: 'Low-top canvas sneakers with a white rubber sole.',
          confidence: 0.7,
          from: 'image',
        },
        category: { value: 'shoes', confidence: 0.9, from: 'image' },
        price: { value: { amount: 6500, currency: 'USD' }, confidence: 0.97, from: 'text' },
        variants: ['7', '8', '9', '10'].map((size) => ({ options: { size }, stock: null })),
      },
      questions: [
        {
          id: 'stock_split',
          text: '3 pairs in total, or 3 per size?',
          choices: ['3 in total', '3 per size'],
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`draft upsert: ${res.status} ${await res.text()}`);
  return res.json();
}

/** Signs in as the demo vendor with an email and a password, and returns the session cookie. */
async function vendorCookie(): Promise<string> {
  if (!PASSWORD)
    throw new Error('Set DEMO_PASSWORD (and DEMO_EMAIL) to the demo account of the seed.');
  const res = await fetch(`${CORE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, device_label: 'demo script' }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!res.ok || !cookie) throw new Error(`sign-in failed: ${res.status}`);
  return cookie;
}

/** Uploads a local image the way the dashboard does (presigned PUT) and returns its storage key. */
async function upload(cookie: string, file: string): Promise<string> {
  const bytes = readFileSync(file);
  const type = file.endsWith('.webp')
    ? 'image/webp'
    : file.endsWith('.png')
      ? 'image/png'
      : 'image/jpeg';
  const up = await fetch(`${CORE}/api/v1/media/uploads`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: ORIGIN },
    body: JSON.stringify({ content_type: type, size_bytes: bytes.length }),
  }).then((r) => r.json());
  const put = await fetch(up.upload_url, { method: 'PUT', headers: up.headers, body: bytes });
  if (!put.ok) throw new Error(`upload of ${file}: ${put.status}`);
  return up.storage_key as string;
}

/** Photos for the demo shop, from the site's own pictures (public/), and two more products. */
async function dressUp() {
  const cookie = await vendorCookie();
  const pub = (f: string) => join(here, '../public', f);
  const api = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${CORE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie, origin: ORIGIN, ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async (r) => {
      const json = await r.json().catch(() => null);
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(json)}`);
      return json;
    });
  type P = { id: string; title: string; images: unknown[] };
  const products = ((await api('GET', '/api/v1/inventory')) as { data: P[] }).data;
  const done: string[] = [];
  // Art-directed shots (public/storefront/demo): each product on warm paper, one light, one contact shadow.
  const shots = readdirSync(pub('storefront/demo')).filter((f) => f.endsWith('.webp'));
  let i = 0;
  for (const p of products) {
    if (p.images.length > 0 || shots.length === 0) continue;
    const shot = shots[i++ % shots.length] as string;
    await api('PATCH', `/api/v1/inventory/${p.id}`, {
      image_keys: [await upload(cookie, pub(`storefront/demo/${shot}`))],
    });
    done.push(`photo: ${p.title}`);
  }
  const extra = [
    {
      title: 'Woven Raffia Tote',
      description: 'Hand-woven raffia with a canvas strap. Fits a laptop.',
      price: 4800,
      file: 'storefront/promo-bag.webp',
      on_hand: 4,
    },
    {
      title: 'Cedar Room Spray',
      description: 'Cedar, amber and orange blossom. 50 ml bottle.',
      price: 2200,
      file: 'landing/products/perfume.webp',
      on_hand: 6,
    },
  ];
  for (const x of extra) {
    if (products.some((p) => p.title === x.title)) continue;
    await api(
      'POST',
      '/api/v1/inventory',
      {
        title: x.title,
        description: x.description,
        price: { amount: x.price, currency: 'USD' },
        image_keys: [await upload(cookie, pub(x.file))],
        variants: [{ options: {}, on_hand: x.on_hand }],
      },
      { 'idempotency-key': randomUUID() },
    );
    done.push(`created: ${x.title}`);
  }
  return { done };
}

type ChatSession = { session_token: string; conversation_id: string };

async function chat(texts: string[]) {
  const open = await fetch(`${AGENT}/api/v1/chat/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ store_slug: SLUG, locale: 'en' }),
  });
  if (!open.ok) throw new Error(`chat session: ${open.status} ${await open.text()}`);
  const session = (await open.json()) as ChatSession;
  for (const text of texts) {
    const sent = await fetch(`${AGENT}/api/v1/chat/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.session_token}`,
      },
      body: JSON.stringify({ client_message_id: randomUUID(), kind: 'text', text }),
    });
    if (!sent.ok) throw new Error(`chat message: ${sent.status} ${await sent.text()}`);
    // Let the assistant answer before the next message.
    await new Promise((r) => setTimeout(r, 2500));
  }
  return { conversation_id: session.conversation_id };
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  try {
    let out: unknown;
    if (req.method === 'POST' && url.pathname === '/order') out = await order();
    else if (req.method === 'POST' && url.pathname === '/photos') out = await dressUp();
    else if (req.method === 'POST' && url.pathname === '/draft') out = await completeDraft();
    else if (req.method === 'POST' && url.pathname === '/chat')
      out = await chat(url.searchParams.getAll('text'));
    else {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain' }).end(String(e));
  }
}).listen(PORT, () => {
  console.log(`Demo customer on http://localhost:${PORT}  (POST /order)`);
});

process.on('SIGINT', () => process.exit(0));
