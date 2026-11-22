// The back end of the free split demo (infra/split/README.md) in one container: core, the agent, the fake wallets
// and a small Nostr relay for them, behind one port. The web app runs elsewhere (Vercel) and calls this port for
// /api/v1, like the rewrites of next.config.ts do locally. Demo only, never in production: the wallets are fake.
//
// 1. Answers on $PORT at once, so the host sees the service start; requests wait until everything is ready.
// 2. Starts the relay (in this process), the fake wallets, then core, which applies the migrations.
// 3. On an empty database: links the platform wallet and makes Maison Sokhna (apps/core/scripts/demo-shop.mts).
// 4. Starts the agent.
//
// Routing: /api/v1/chat, /conversations and /assistant go to the agent, the rest of /api/v1 to core, and
// POST /demo-wallet/pay to the fake wallets (the web app's "Pay with the demo wallet"). /internal/* is never routed.
//
// TESTWALLET_SEED  a random secret the wallets' keys are derived from: the disk is wiped on every restart, and the
//                  links saved in the database must keep pointing at the same wallets.
import { type ChildProcess, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { TestRelay } from '@selly/nwc/testkit';

const PORT = Number(process.env.PORT ?? 10000);
// The repository in the image (infra/split/Dockerfile): commands run from its root.
const REPO = process.env.REPO_ROOT ?? '/repo';
const CORE = 'http://127.0.0.1:4000';
const RELAY_PORT = 7777;
const WALLET_PORT = 7788;
const SLUG = 'maison-sokhna';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ready = false;
let markReady = () => {};
const whenReady = new Promise<void>((resolve) => {
  markReady = resolve;
});

const AGENT_PATHS = /^\/api\/v1\/(chat|conversations|assistant)(\/|\?|$)/;
function target(method: string, url: string): { port: number; path: string } | null {
  if (url === '/healthz') return { port: 4000, path: url };
  if (method === 'POST' && url === '/demo-wallet/pay') return { port: WALLET_PORT, path: '/pay' };
  if (AGENT_PATHS.test(url)) return { port: 4100, path: url };
  if (url.startsWith('/api/v1/')) return { port: 4000, path: url };
  return null;
}

// The public photos (CDN_BASE_URL = this service + /media), read from the public bucket with the service's keys:
// some S3 services (Neon's) have no public buckets.
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION ?? 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  },
});
async function media(key: string, res: ServerResponse) {
  try {
    const obj = await s3.send(
      new GetObjectCommand({ Bucket: process.env.S3_BUCKET_PUBLIC, Key: key }),
    );
    res.writeHead(200, {
      'content-type': obj.ContentType ?? 'application/octet-stream',
      ...(obj.ContentLength !== undefined ? { 'content-length': String(obj.ContentLength) } : {}),
      // Keys are never reused for other content (a new upload gets a new key).
      'cache-control': 'public, max-age=31536000, immutable',
    });
    (obj.Body as Readable).pipe(res);
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    res.writeHead(status === 404 || status === 403 ? 404 : 502).end();
  }
}

createServer((req, res) => {
  const url = req.url ?? '/';
  if (req.method === 'GET' && url.startsWith('/media/')) {
    const key = decodeURIComponent(url.slice('/media/'.length).split('?')[0] ?? '');
    if (!key || key.split('/').some((part) => part === '' || part === '..'))
      return res.writeHead(404).end();
    return void media(key, res);
  }
  const to = target(req.method ?? 'GET', url);
  if (!to) return res.writeHead(404).end();
  if (ready) return proxy(req, res, to);
  // The host's health check is told at once; a visitor who wakes the service waits for it (about a minute).
  if (url === '/healthz') return res.writeHead(503, { 'retry-after': '20' }).end();
  void Promise.race([whenReady, sleep(100_000)]).then(() =>
    ready ? proxy(req, res, to) : res.writeHead(503, { 'retry-after': '20' }).end(),
  );
}).listen(PORT, '0.0.0.0');
console.log(`split: listening on ${PORT}`);

function proxy(req: IncomingMessage, res: ServerResponse, to: { port: number; path: string }) {
  // Streams both ways, so server-sent events go through unbuffered.
  const up = request(
    {
      host: '127.0.0.1',
      port: to.port,
      path: to.path,
      method: req.method,
      headers: req.headers,
    },
    (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    },
  );
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(up);
  res.on('close', () => up.destroy());
}

const children: ChildProcess[] = [];
function start(name: string, command: string, env: Record<string, string> = {}) {
  const child = spawn(command, {
    cwd: REPO,
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  child.on('exit', (code) => {
    console.error(`split: ${name} stopped (exit ${code})`);
    process.exit(1);
  });
  children.push(child);
  return child;
}
const run = (command: string, env: Record<string, string> = {}) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, {
      cwd: REPO,
      shell: true,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    });
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command}: exit ${code}`)),
    );
  });
async function waitFor(url: string, name: string) {
  for (let i = 0; i < 180; i++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await sleep(1000);
  }
  throw new Error(`split: ${name} did not start`);
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    for (const c of children) c.kill('SIGTERM');
    process.exit(0);
  });

// The relay keeps a copy of every event for tests' assertions: emptied here, or it grows for as long as it runs.
const relay = await TestRelay.start(RELAY_PORT);
setInterval(() => relay.received.splice(0), 60_000).unref();

const seed = process.env.TESTWALLET_SEED ?? '';
if (seed.length < 32) throw new Error('split: set TESTWALLET_SEED, 32 characters or more');
const key = (label: string) => createHmac('sha256', seed).update(label).digest('hex');
const keys = Object.fromEntries(
  ['vendor', 'platform', 'demo'].map((role) => [
    role,
    { walletSecret: key(`${role}/wallet`), clientSecret: key(`${role}/client`) },
  ]),
);
// Read back by apps/core/scripts/testwallet.mts, which takes the path the same way.
const STATE = process.env.SPLIT_WALLET_STATE ?? '/tmp/testwallet.json';
writeFileSync(new URL(`file://${STATE}`), JSON.stringify(keys));
start('the fake wallets', 'pnpm dev:testwallet', {
  TESTWALLET_RELAY: `ws://127.0.0.1:${RELAY_PORT}`,
  TESTWALLET_STATE: STATE,
  TESTWALLET_PORT: String(WALLET_PORT),
  NODE_OPTIONS: '--max-old-space-size=96',
});
await waitFor(`http://127.0.0.1:${WALLET_PORT}/uris`, 'the fake wallets');

start('core', 'node --max-old-space-size=160 apps/core/dist/index.js');
await waitFor(`${CORE}/healthz`, 'core');

const shop = (await fetch(`${CORE}/api/v1/stores/${SLUG}`)).status;
if (shop !== 200 && shop !== 404) throw new Error(`split: core answered ${shop} for the demo shop`);
if (shop === 404) {
  console.log('split: empty database, making Maison Sokhna (two or three minutes)');
  await run('pnpm testwallet link --platform');
  await run('pnpm --filter @selly/core exec tsx scripts/demo-shop.mts', {
    CORE,
    TESTWALLET: `http://127.0.0.1:${WALLET_PORT}`,
  });
  if (process.env.DEMO_LANG === 'en')
    await run('pnpm --filter @selly/core exec tsx scripts/demo-shop-en.mts', {
      CORE,
      TESTWALLET: `http://127.0.0.1:${WALLET_PORT}`,
    });
}

start('the agent', 'node --max-old-space-size=128 apps/agent/dist/index.js');
await waitFor('http://127.0.0.1:4100/healthz', 'the agent');
ready = true;
markReady();
console.log(`split: ready, ${process.env.APP_BASE_URL}/s/${SLUG}`);
