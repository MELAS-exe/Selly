// The back end of the free split demo (infra/split/README.md) in one container: core and the agent behind one port.
// The web app runs elsewhere (Vercel) and calls this port for /api/v1, like the rewrites of next.config.ts do locally.
//
// 1. Answers on $PORT at once, so the host sees the service start; requests wait until everything is ready.
// 2. Starts core, which applies the migrations and (SEED_DEMO=true) loads the Maple & Co demo shop.
// 3. Starts the agent.
//
// Routing: /api/v1/chat, /conversations and /assistant go to the agent, the rest of /api/v1 to core (the Stripe
// webhook included), and GET /media/<key> reads a public photo. /internal/* is never routed.
import { type ChildProcess, spawn } from 'node:child_process';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

const PORT = Number(process.env.PORT ?? 10000);
// The repository in the image (infra/split/Dockerfile): commands run from its root.
const REPO = process.env.REPO_ROOT ?? '/repo';
const CORE = 'http://127.0.0.1:4000';
const SLUG = 'maple-and-co';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ready = false;
let markReady = () => {};
const whenReady = new Promise<void>((resolve) => {
  markReady = resolve;
});

const AGENT_PATHS = /^\/api\/v1\/(chat|conversations|assistant)(\/|\?|$)/;
function target(method: string, url: string): { port: number; path: string } | null {
  if (url === '/healthz') return { port: 4000, path: url };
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

start('core', 'node --max-old-space-size=160 apps/core/dist/index.js');
await waitFor(`${CORE}/healthz`, 'core');

const shop = (await fetch(`${CORE}/api/v1/stores/${SLUG}`)).status;
if (shop === 404)
  console.log('split: no demo shop yet (set SEED_DEMO=true on an empty database to load one)');

start('the agent', 'node --max-old-space-size=128 apps/agent/dist/index.js');
await waitFor('http://127.0.0.1:4100/healthz', 'the agent');
ready = true;
markReady();
console.log(`split: ready, ${process.env.APP_BASE_URL}/s/${SLUG}`);
