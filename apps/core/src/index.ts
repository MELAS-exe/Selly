import { createDb, runMigrations } from '@selly/db';
import { buildApp } from './app';
import { loadConfig } from './config';
import { type Context, type Database, silentLogger } from './context';
import { seedDemo } from './dev/seed';
import { PgLeader } from './leader';
import { purgeOldPasswordResets } from './modules/auth/service';
import { deliverAlerts, webPushSender } from './modules/events/alerts';
import { dispatchOnce } from './modules/events/dispatcher';
import { emailSender } from './modules/events/email';
import { purgeOldNotifications } from './modules/events/notifications';
import { failStaleDrafts } from './modules/inventory/drafts';
import { objectStoreFromConfig } from './modules/media/storage';
import { FakePaymentProvider } from './modules/payments/fake';
import type { PaymentProvider } from './modules/payments/provider';
import { reconcileLateOnce, reconcileOnce } from './modules/payments/service';
import { StripePaymentProvider, stripeClient } from './modules/payments/stripe';
import {
  reconcileLateSubscriptionPayments,
  reconcileSubscriptionPayments,
  runSubscriptionJob,
} from './modules/subscriptions/billing';
import { PgSignals, Signals } from './signals';

async function main() {
  // loadConfig refuses PAYMENT_PROVIDER=stripe without both Stripe secrets, before anything else starts.
  const config = loadConfig();

  const { db: pgDb, pool, close } = createDb(config.DATABASE_URL);
  const db = pgDb as unknown as Database;
  const now = () => new Date();

  if (config.MIGRATE_ON_START) {
    await runMigrations(pgDb, config.MIGRATIONS_DIR);
  }
  if (config.SEED_DEMO) await seedDemo(db);

  const payments: PaymentProvider =
    config.PAYMENT_PROVIDER === 'stripe'
      ? new StripePaymentProvider(
          stripeClient(config.STRIPE_SECRET_KEY, config.STRIPE_PUBLISHABLE_KEY),
          config.STRIPE_WEBHOOK_SECRET,
          now,
          config.STRIPE_CONNECT_WEBHOOK_SECRET,
          config.APP_BASE_URL,
        )
      : new FakePaymentProvider(config.APP_BASE_URL, now);

  // The logger and the mail sender need the app, which needs the context: they are filled in below.
  const ctx: Context = {
    config,
    db,
    now,
    payments,
    media: objectStoreFromConfig(config),
    signals: new Signals(),
    log: silentLogger,
    email: null,
  };
  const app = buildApp(ctx);
  ctx.log = app.log;
  ctx.email = emailSender(config, app.log);
  const signals = new PgSignals(pool, app.log);
  ctx.signals = signals;
  await signals.start();
  if (config.NODE_ENV === 'production' && config.MEDIA_STORE === 'memory')
    app.log.warn(
      'MEDIA_STORE=memory: uploads live in this process and are lost on restart. Use s3.',
    );
  if (config.PAYMENT_PROVIDER === 'fake')
    app.log.warn(
      'PAYMENT_PROVIDER=fake: payments are simulated and no money moves. Development only.',
    );
  if (!ctx.email)
    app.log.warn('EMAIL_PROVIDER is none: password reset links and email alerts cannot be sent.');

  // Background work runs on one process only, the job leader (advisory lock). HTTP requests are served by every
  // process.
  const leader = new PgLeader(pool, app.log);
  await leader.start();

  const timers: NodeJS.Timeout[] = [];
  /** Runs `fn` every `ms` on the leader, never twice at once. */
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
    if (ms <= 0) return;
    let running = false;
    timers.push(
      setInterval(async () => {
        if (running || !leader.isLeader()) return;
        running = true;
        try {
          await fn();
        } catch (err) {
          app.log.error({ err }, `${name} failed`);
        } finally {
          running = false;
        }
      }, ms),
    );
  };

  // Reconciler: asks Stripe about open Checkout Sessions and expires unpaid orders (architecture.md 7.3).
  every(config.RECONCILE_INTERVAL_MS, 'reconciler', async () => {
    await reconcileOnce(ctx, app.log);
    await reconcileSubscriptionPayments(ctx, app.log);
  });
  // Sessions paid after they expired (architecture.md 4.4).
  every(config.LATE_PAYMENT_INTERVAL_MS, 'late payment check', async () => {
    await reconcileLateOnce(ctx, app.log);
    await reconcileLateSubscriptionPayments(ctx, app.log);
  });
  // Event dispatcher: delivers the outbox to the agent, signed, in order per order.
  every(config.EVENTS_DISPATCH_INTERVAL_MS, 'event dispatch', () =>
    dispatchOnce(ctx, { agentUrl: config.AGENT_URL, secret: config.EVENTS_HMAC_SECRET }),
  );
  // Subscription status job (grace, suspension, booked plans, reminders) and drafts the agent never answered.
  every(config.SUBSCRIPTION_JOB_INTERVAL_MS, 'subscription job', async () => {
    await runSubscriptionJob(ctx);
    await failStaleDrafts(ctx);
  });
  // Alerts outside the dashboard: Web Push and email.
  const senders = { email: ctx.email, push: webPushSender(config) };
  if (!senders.push) app.log.warn('No VAPID keys: Web Push alerts are off.');
  every(config.ALERTS_INTERVAL_MS, 'alerts', () => deliverAlerts(ctx, senders));
  // Housekeeping: old dashboard notifications and password reset links.
  every(3_600_000, 'cleanup', async () => {
    await purgeOldNotifications(db, now());
    await purgeOldPasswordResets(db, now());
  });

  const shutdown = async () => {
    for (const t of timers) clearInterval(t);
    leader.close();
    signals.close();
    await app.close();
    await close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await app.listen({ port: config.CORE_PORT, host: config.CORE_HOST });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
