import path from 'node:path';
import { z } from 'zod';

const DEV_SERVICE_TOKEN_DEFAULT = 'dev-agent-token';
const DEV_EVENTS_SECRET_DEFAULT = 'dev-events-secret';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CORE_PORT: z.coerce.number().int().default(4000),
  // 127.0.0.1 when another process in the same container is the only way in (infra/split).
  CORE_HOST: z.string().default('0.0.0.0'),
  // Proxies in front of core whose X-Forwarded-For is believed: 1 for the web app, 2 with a CDN in front.
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
  APP_BASE_URL: z.url().default('http://localhost:3000'),
  CDN_BASE_URL: z.url().default('http://localhost:9000/selly-public'),
  // Where images and voice notes live. 'memory' keeps them in the process (tests, development without MinIO).
  MEDIA_STORE: z.enum(['memory', 's3']).default('memory'),
  S3_ENDPOINT: z.string().default('http://localhost:9000'),
  // The address browsers reach for presigned uploads, when it differs (http://localhost:9000 next to http://minio:9000).
  S3_PRESIGN_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('us-east-1'),
  // MinIO and most S3-compatible services need path-style URLs.
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  S3_BUCKET_PUBLIC: z.string().default('selly-public'),
  S3_BUCKET_PRIVATE: z.string().default('selly-private'),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  DATABASE_URL: z.string().default('postgres://selly:selly@localhost:5432/selly'),
  // 'fake' simulates Stripe in memory (development and tests, no network). 'stripe' uses Stripe Checkout and Connect.
  PAYMENT_PROVIDER: z.enum(['fake', 'stripe']).default('fake'),
  STRIPE_SECRET_KEY: z.string().default(''),
  // Used by core only to create Connect account tokens (live mode refuses tokens made with the secret key).
  STRIPE_PUBLISHABLE_KEY: z.string().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().default(''),
  // Signing secret of the endpoint for connected accounts' events (v1 account.updated, scope "Connected accounts").
  // Optional: without it, payout status still refreshes when the vendor returns from Stripe and when the dashboard
  // asks. v2 account events (scope "Your account") can go to the main endpoint or to this one.
  STRIPE_CONNECT_WEBHOOK_SECRET: z.string().default(''),
  // The platform's share of each order, in basis points (100 = 1 %). Stripe Connect application fee.
  PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(3000).default(0),
  // ISO 4217 currency of Selly's own subscription plans.
  PLATFORM_CURRENCY: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('USD'),
  // Country of a new Stripe Express account when the vendor does not pick one (ISO 3166-1 alpha-2).
  STRIPE_CONNECT_COUNTRY_DEFAULT: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .default('US'),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().default(5000),
  // Looks up invoices that expired in the last 24 hours, for late payments. 0 turns it off.
  LATE_PAYMENT_INTERVAL_MS: z.coerce.number().int().min(0).default(600_000),
  // Grace, suspension, booked plans and renewal reminders (architecture.md section 4.4). 0 turns the job off.
  SUBSCRIPTION_JOB_INTERVAL_MS: z.coerce.number().int().min(0).default(300_000),
  SERVICE_TOKEN_AGENT: z.string().min(8).default(DEV_SERVICE_TOKEN_DEFAULT),
  // More service tokens with fewer scopes, as JSON (scopes.ts): [{"name":"ops","token":"...","scopes":["orders:read"]}].
  SERVICE_TOKENS: z.string().default(''),
  // Live streams wake on LISTEN/NOTIFY; this poll is the fallback when that connection is down.
  SSE_POLL_MS: z.coerce.number().int().default(10_000),
  // How often the vendor's live stream checks that its session is still valid.
  VENDOR_STREAM_SESSION_CHECK_MS: z.coerce.number().int().min(10).default(60_000),
  // Where core delivers its events (outbox) and the secret both sides sign them with.
  AGENT_URL: z.url().default('http://localhost:4100'),
  EVENTS_HMAC_SECRET: z.string().min(8).default(DEV_EVENTS_SECRET_DEFAULT),
  // 0 turns the dispatcher off (events stay in the outbox).
  EVENTS_DISPATCH_INTERVAL_MS: z.coerce.number().int().min(0).default(1000),
  // Web Push (VAPID). Without the keys, alerts stay on the dashboard. The web app needs the public key too.
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:support@selly.example'),
  // Email (modules/events/email.ts): password resets, alert address codes and alerts. none, log (development:\n  // printed, not sent) or resend.
  EMAIL_PROVIDER: z.enum(['none', 'log', 'resend']).default('none'),
  RESEND_API_KEY: z.string().default(''),
  EMAIL_FROM: z.string().default('Selly <no-reply@selly.app>'),
  // How often the alert worker runs. 0 turns it off.
  ALERTS_INTERVAL_MS: z.coerce.number().int().min(0).default(5_000),
  // Migrations ship with the image at /app/migrations (see apps/core/Dockerfile). In a checkout they live in packages/db.
  MIGRATIONS_DIR: z.string().default(path.resolve(process.cwd(), '../../packages/db/migrations')),
  MIGRATE_ON_START: flag,
  SEED_DEMO: flag,
  // The local Docker stack runs NODE_ENV=production with development values on purpose, and says so with this.
  ALLOW_DEV_SECRETS: flag,
});

export type Config = z.infer<typeof schema>;

export const DEV_SERVICE_TOKEN = DEV_SERVICE_TOKEN_DEFAULT;
export const DEV_EVENTS_SECRET = DEV_EVENTS_SECRET_DEFAULT;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = schema.parse(env);
  // A production process must not run on the dev token that ships in this repository. The local Docker stack runs
  // NODE_ENV=production with dev values on purpose, and says so with ALLOW_DEV_SECRETS=true.
  if (config.NODE_ENV === 'production' && !config.ALLOW_DEV_SECRETS) {
    const weak = (name: 'SERVICE_TOKEN_AGENT' | 'EVENTS_HMAC_SECRET', dev: string) =>
      !env[name] || config[name] === dev || config[name].length < 32;
    for (const [name, dev] of [
      ['SERVICE_TOKEN_AGENT', DEV_SERVICE_TOKEN],
      ['EVENTS_HMAC_SECRET', DEV_EVENTS_SECRET],
    ] as const) {
      if (weak(name, dev)) {
        throw new Error(
          `${name} must be set to a random value of at least 32 characters in production ` +
            '(set ALLOW_DEV_SECRETS=true only for a local stack).',
        );
      }
    }
  }
  if (config.PAYMENT_PROVIDER === 'stripe') {
    const missing = (['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] as const).filter(
      (k) => !config[k],
    );
    if (missing.length > 0)
      throw new Error(`PAYMENT_PROVIDER=stripe needs ${missing.join(' and ')}.`);
  } else if (config.NODE_ENV === 'production' && !config.ALLOW_DEV_SECRETS) {
    throw new Error(
      'PAYMENT_PROVIDER=fake simulates payments and must not run in production ' +
        '(set ALLOW_DEV_SECRETS=true only for a local stack).',
    );
  }
  if (config.NODE_ENV === 'production' && config.SERVICE_TOKENS.trim()) {
    const extra = JSON.parse(config.SERVICE_TOKENS) as { name?: string; token?: string }[];
    const weak = extra.find((t) => (t.token ?? '').length < 32);
    if (weak)
      throw new Error(`SERVICE_TOKENS: the "${weak.name}" token must be at least 32 characters.`);
  }
  return config;
}
