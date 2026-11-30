// Alerts outside the dashboard: which notifications become a Web Push or an email, sent once, to whom; dead
// browsers dropped; email alerts only on plans that include them.
import { randomBytes } from 'node:crypto';
import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Alert,
  type AlertSenders,
  alertFor,
  deliverAlerts,
  type PushTarget,
  webPushSender,
} from './modules/events/alerts';
import { notifyVendor } from './modules/events/notifications';
import { createShop, createTestApp, type TestApp } from './testing';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

function fakeSenders(gone: Set<string> = new Set()) {
  const pushes: { endpoint: string; alert: Alert }[] = [];
  const mails: { to: string; subject: string }[] = [];
  const senders: AlertSenders = {
    push: {
      send: async (target: PushTarget, alert: Alert) => {
        if (gone.has(target.endpoint)) return { gone: true };
        pushes.push({ endpoint: target.endpoint, alert });
        return { gone: false };
      },
    },
    email: { send: async (m) => void mails.push({ to: m.to, subject: m.subject }) },
  };
  return { senders, pushes, mails };
}

async function browser(vendorId: string, name: string) {
  const endpoint = `https://push.example/${name}-${randomBytes(4).toString('hex')}`;
  await t.db.insert(core.pushSubscriptions).values({ vendorId, endpoint, p256dh: 'k', auth: 'a' });
  return endpoint;
}

const notify = (
  vendorId: string,
  type: Parameters<typeof notifyVendor>[1]['type'],
  data: Record<string, unknown>,
) => notifyVendor(t.db, { vendorId, type, data, now: t.clock.now() });

describe('alert worker', () => {
  it('pushes a paid order to every browser of the vendor, once, and drops a browser that unsubscribed', async () => {
    const s = await createShop(t.db, 'alert-a');
    const phone = await browser(s.vendorId, 'phone');
    const old = await browser(s.vendorId, 'old');
    const { senders, pushes } = fakeSenders(new Set([old]));

    await notify(s.vendorId, 'order.paid', {
      order_id: 'o1',
      number: 'A7K2',
      total: { amount: 8400, currency: 'USD' },
    });
    await notify(s.vendorId, 'usage.warning', { metric: 'agent_turns', percent: 80 });
    await deliverAlerts(t.ctx, senders);

    expect(pushes).toEqual([
      {
        endpoint: phone,
        alert: {
          title: 'Order A7K2 paid',
          body: '$84.00 paid by card. Get the order ready.',
          url: 'http://localhost:3000/app/orders/o1',
          tag: 'order-o1',
        },
      },
    ]);
    const [gone] = await t.db
      .select()
      .from(core.pushSubscriptions)
      .where(eq(core.pushSubscriptions.endpoint, old));
    expect(gone?.revokedAt).not.toBeNull();

    // Claimed: a second pass sends nothing.
    await deliverAlerts(t.ctx, senders);
    expect(pushes).toHaveLength(1);
  });

  it('respects the vendor’s choice, and emails only on plans that include email alerts', async () => {
    const pro = await createShop(t.db, 'alert-pro', { plan: 'pro' });
    const starter = await createShop(t.db, 'alert-starter', { plan: 'starter' });
    const alerts = {
      web_push: false,
      email_enabled: true,
      email: { address: 'owner@example.test', verified_at: '2026-11-01T00:00:00Z' },
    };
    for (const v of [pro, starter])
      await t.db
        .update(core.vendors)
        .set({ settings: { alerts } })
        .where(eq(core.vendors.id, v.vendorId));
    await browser(pro.vendorId, 'pro-phone');
    const { senders, pushes, mails } = fakeSenders();

    for (const v of [pro, starter])
      await notify(v.vendorId, 'subscription.updated', { reason: 'reminder', days_left: 3 });
    await deliverAlerts(t.ctx, senders);

    expect(pushes).toEqual([]); // web_push off
    expect(mails).toEqual([
      { to: 'owner@example.test', subject: 'Your subscription ends in 3 days' },
    ]);
  });

  it('turns a restricted payout account into an alert, and ignores other payout updates', () => {
    const base = { id: 'x', type: 'payouts.updated' } as const;
    expect(alertFor({ ...base, data: { status: 'active' } }, 'https://x.test')).toBeNull();
    expect(alertFor({ ...base, data: { status: 'restricted' } }, 'https://x.test')).toMatchObject({
      title: 'Your payouts need attention',
      url: 'https://x.test/app/payouts',
    });
  });

  it('is off without VAPID keys', () => {
    expect(
      webPushSender({ VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: 'mailto:x@y.z' }),
    ).toBeNull();
  });
});

describe('alerts by email', () => {
  it('confirms the address with a code, then sends alerts there', async () => {
    const s = await createShop(t.db, 'alerts-email');
    const [v] = await t.db.select().from(core.vendors).where(eq(core.vendors.id, s.vendorId));
    const { requestEmail, verifyEmail } = await import('./modules/events/email');
    await requestEmail(t.ctx, v as never, 'Maya@Example.com');
    const code = /(\d{6})/.exec(t.emails.at(-1)?.subject ?? '')?.[1] as string;
    expect(t.emails.at(-1)?.to).toBe('maya@example.com');
    const [pending] = await t.db.select().from(core.vendors).where(eq(core.vendors.id, s.vendorId));
    await expect(
      verifyEmail(t.ctx, pending as never, code === '000000' ? '111111' : '000000'),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const [again] = await t.db.select().from(core.vendors).where(eq(core.vendors.id, s.vendorId));
    expect((await verifyEmail(t.ctx, again as never, code)).email.address).toBe('maya@example.com');

    await t.db.transaction((tx) =>
      notifyVendor(tx, {
        vendorId: s.vendorId,
        type: 'order.paid',
        data: { number: 'E1', order_id: 'x', total: { amount: 1000, currency: 'USD' } },
        now: t.clock.now(),
      }),
    );
    const sent: string[] = [];
    await deliverAlerts(t.ctx, {
      push: null,
      email: { send: async (m) => void sent.push(`${m.to} ${m.subject}`) },
    });
    expect(sent).toContain('maya@example.com Order E1 paid');
  });
});
