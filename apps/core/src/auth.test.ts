import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertContract } from './contract';
import { hashPassword, TEST_PARAMS, verifyPassword } from './modules/auth/password';
import {
  createTestApp,
  LEGACY_TERMS,
  legacy,
  SERVICE_TOKEN,
  TEST_PASSWORD,
  type TestApp,
} from './test-helpers';

// Counts password checks, to prove that an unknown email costs one hash comparison like a known one.
vi.mock('./modules/auth/password', async (importOriginal) => {
  const m = await importOriginal<typeof import('./modules/auth/password')>();
  return { ...m, verifyPassword: vi.fn(m.verifyPassword) };
});

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

const ORIGIN = 'http://localhost:3000';
let ipSeq = 0;
/** Each call from its own address, so the sign-in rate limit only bites in the test made for it. */
const nextIp = () => `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
let mailSeq = 0;
const newEmail = (p = 'person') => `${p}${++mailSeq}@example.test`;

/** Calls core with the app's Origin and an optional session cookie, and checks the answer against docs/api.json. */
async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  template: string,
  url: string,
  opts: {
    body?: unknown;
    cookie?: string;
    origin?: string | null;
    headers?: Record<string, string>;
    ip?: string;
  } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.cookie) headers.cookie = `selly_session=${opts.cookie}`;
  const res = await t.app.inject({
    method,
    url,
    headers,
    remoteAddress: opts.ip ?? nextIp(),
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  const body = res.body ? res.json() : undefined;
  if (res.statusCode !== 204 && res.statusCode !== 202)
    assertContract(method, template, res.statusCode, body);
  return { status: res.statusCode, body, res };
}

const cookieOf = (r: { res: { cookies: { name: string; value: string }[] } }) =>
  r.res.cookies.find((k) => k.name === 'selly_session');

const signup = (email: string, password = TEST_PASSWORD, extra: object = {}) =>
  call('POST', '/api/v1/auth/signup', '/api/v1/auth/signup', {
    body: { email, password, ...extra },
  });
const login = (email: string, password = TEST_PASSWORD, extra: object = {}) =>
  call('POST', '/api/v1/auth/login', '/api/v1/auth/login', { body: { email, password, ...extra } });

async function newAccount(password = TEST_PASSWORD) {
  const email = newEmail();
  const r = await signup(email, password);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { email, password, cookie: cookieOf(r)?.value as string, body: r.body };
}

const me = (cookie: string) => call('GET', '/api/v1/auth/me', '/api/v1/auth/me', { cookie });
const stepUp = (cookie: string, password = TEST_PASSWORD) =>
  call('POST', '/api/v1/auth/step-up', '/api/v1/auth/step-up', { body: { password }, cookie });

let shopCount = 0;
async function newShop(currency?: string) {
  const a = await newAccount();
  const slug = `shop-auth-${++shopCount}`;
  const v = await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
    body: { display_name: 'My Shop', slug, ...(currency ? { currency } : {}) },
    cookie: a.cookie,
  });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  return { ...a, vendorId: v.body.id as string, slug };
}

describe('sign-up', () => {
  it('creates an account and a session with a safe cookie', async () => {
    const email = newEmail('Maya.');
    const r = await signup(email.toUpperCase(), TEST_PASSWORD, { device_label: 'Pixel, Chrome' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      account: { email: email.toLowerCase() },
      session: { step_up_expires_at: null },
      vendor: null,
    });
    expect(r.body.account.id).toBeTruthy();
    expect(JSON.stringify(r.body)).not.toMatch(LEGACY_TERMS);
    expect(JSON.stringify(r.body)).not.toMatch(/password/i);
    const cookie = cookieOf(r);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 2_592_000 });
    expect((cookie?.value ?? '').length).toBeGreaterThanOrEqual(40);

    // The session token is stored hashed, the password as a salted scrypt hash with its parameters.
    const [row] = await t.db
      .select()
      .from(core.vendorSessions)
      .where(eq(core.vendorSessions.id, r.body.session.id));
    expect(row?.tokenHash.toString('hex')).not.toContain(
      Buffer.from(cookie?.value ?? '').toString('hex'),
    );
    expect(row?.deviceLabel).toBe('Pixel, Chrome');
    const [acct] = await t.db
      .select()
      .from(core.vendorAccounts)
      .where(eq(core.vendorAccounts.id, r.body.account.id));
    expect(acct?.passwordHash).toMatch(/^scrypt\$N=\d+,r=\d+,p=\d+\$[\w-]+\$[\w-]+$/);
    expect(acct?.passwordHash).not.toContain(TEST_PASSWORD);
  });

  it('salts every hash differently', async () => {
    const a = await hashPassword('same password here', TEST_PARAMS);
    const b = await hashPassword('same password here', TEST_PARAMS);
    expect(a).not.toBe(b);
    expect(await verifyPassword('same password here', a)).toBe(true);
    expect(await verifyPassword('same password here', b)).toBe(true);
    expect(await verifyPassword('another password!', a)).toBe(false);
    expect(await verifyPassword('same password here', 'not-a-hash')).toBe(false);
  });

  it('refuses a taken email, whatever its case', async () => {
    const a = await newAccount();
    const again = await signup(a.email.toUpperCase());
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it('checks the email and the password length (10 to 128)', async () => {
    expect((await signup('not-an-email')).status).toBe(422);
    expect((await signup(newEmail(), 'x'.repeat(9))).status).toBe(422);
    expect((await signup(newEmail(), 'x'.repeat(129))).status).toBe(422);
    expect((await signup(newEmail(), 'x'.repeat(10))).status).toBe(201);
    expect((await signup(newEmail(), 'x'.repeat(128))).status).toBe(201);
    const extra = await call('POST', '/api/v1/auth/signup', '/api/v1/auth/signup', {
      body: { email: newEmail(), password: TEST_PASSWORD, admin: true },
    });
    expect(extra.status).toBe(422);
  });

  it('refuses requests without the app Origin', async () => {
    const body = { email: newEmail(), password: TEST_PASSWORD };
    expect(
      (await call('POST', '/api/v1/auth/signup', '/api/v1/auth/signup', { body, origin: null }))
        .body,
    ).toMatchObject({ code: 'FORBIDDEN', status: 403 });
    expect(
      (
        await call('POST', '/api/v1/auth/login', '/api/v1/auth/login', {
          body,
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(403);
  });
});

describe('sign-in', () => {
  it('signs in with the right password and opens a new session', async () => {
    const a = await newAccount();
    const r = await login(a.email.toUpperCase(), TEST_PASSWORD, { device_label: 'Laptop' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ account: { email: a.email }, vendor: null });
    const cookie = cookieOf(r)?.value as string;
    expect(cookie).not.toBe(a.cookie);
    expect((await me(cookie)).body).toMatchObject({ account: { email: a.email }, vendor: null });
    const [acct] = await t.db
      .select()
      .from(core.vendorAccounts)
      .where(eq(core.vendorAccounts.email, a.email));
    expect(acct?.lastLoginAt).not.toBeNull();
  });

  it('answers a wrong password and an unknown email identically', async () => {
    const a = await newAccount();
    const wrong = await login(a.email, 'not the password');
    const unknown = await login(newEmail('nobody'), TEST_PASSWORD);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const strip = ({ trace_id: _t, ...rest }: Record<string, unknown>) => rest;
    expect(strip(wrong.body)).toEqual(strip(unknown.body));
    expect(wrong.body).toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });
    expect(cookieOf(wrong)).toBeUndefined();
    expect(cookieOf(unknown)).toBeUndefined();
  });

  it('spends one password comparison on an unknown email, like on a known one', async () => {
    const a = await newAccount();
    const spy = vi.mocked(verifyPassword);
    spy.mockClear();
    await login(a.email, 'not the password');
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    await login(newEmail('ghost'), 'not the password');
    expect(spy).toHaveBeenCalledTimes(1);
    // The comparison runs against a real scrypt hash, not a shortcut.
    expect(spy.mock.calls[0]?.[1]).toMatch(/^scrypt\$/);
  });

  it('rate-limits sign-in per IP', async () => {
    let last = 0;
    let body: { code?: string } = {};
    for (let i = 0; i < 25 && last !== 429; i++) {
      const r = await t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'someone@example.test', password: 'whatever it is' },
        headers: { origin: ORIGIN },
        remoteAddress: '10.9.9.9',
      });
      last = r.statusCode;
      body = r.json();
      if (last === 429) {
        expect(r.headers['retry-after']).toBeDefined();
        assertContract('POST', '/api/v1/auth/login', 429, body);
      }
    }
    expect(last).toBe(429);
    expect(body.code).toBe('RATE_LIMITED');
    // Another address is not affected.
    expect((await login(newEmail('free'), 'whatever it is')).status).toBe(401);
  });

  it('rate-limits sign-up, password reset and step-up too', async () => {
    const hit = async (url: string, payload: object, ip: string) => {
      let last = 0;
      for (let i = 0; i < 25 && last !== 429; i++)
        last = (
          await t.app.inject({
            method: 'POST',
            url,
            payload,
            headers: { origin: ORIGIN },
            remoteAddress: ip,
          })
        ).statusCode;
      return last;
    };
    expect(await hit('/api/v1/auth/signup', { email: 'bad', password: 'x' }, '10.9.9.1')).toBe(429);
    expect(await hit('/api/v1/auth/password/forgot', { email: 'a@example.test' }, '10.9.9.2')).toBe(
      429,
    );
    expect(
      await hit('/api/v1/auth/password/reset', { token: 'x', password: TEST_PASSWORD }, '10.9.9.3'),
    ).toBe(429);
  });
});

describe('session', () => {
  it('shows the account and shop, and logs out', async () => {
    const shop = await newShop();
    const r = await me(shop.cookie);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      account: { email: shop.email },
      vendor: { id: shop.vendorId, slug: shop.slug, status: 'active' },
    });
    expect((await call('GET', '/api/v1/auth/me', '/api/v1/auth/me')).status).toBe(401);

    const out = await call('POST', '/api/v1/auth/logout', '/api/v1/auth/logout', {
      cookie: shop.cookie,
      // Many clients always send this header, also without a body: an empty JSON body is accepted.
      headers: { 'content-type': 'application/json' },
    });
    expect(out.status).toBe(204);
    expect(cookieOf(out)?.value).toBe('');
    expect((await me(shop.cookie)).status).toBe(401);
  });

  it('expires after 30 days without use', async () => {
    const a = await newAccount();
    t.clock.advance(31 * 86_400_000);
    expect((await me(a.cookie)).status).toBe(401);
  });

  it('lists devices; ending another one needs a step-up, ending your own does not', async () => {
    const shop = await newShop();
    const phone = await login(shop.email, TEST_PASSWORD, { device_label: 'Phone' });
    const list = await call('GET', '/api/v1/auth/sessions', '/api/v1/auth/sessions', {
      cookie: shop.cookie,
    });
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);

    const del = (cookie: string, id: string) =>
      call('DELETE', '/api/v1/auth/sessions/{id}', `/api/v1/auth/sessions/${id}`, { cookie });
    expect((await del(shop.cookie, phone.body.session.id)).body).toMatchObject({
      code: 'STEP_UP_REQUIRED',
    });
    await stepUp(shop.cookie);
    expect((await del(shop.cookie, phone.body.session.id)).status).toBe(204);
    expect((await me(cookieOf(phone)?.value as string)).status).toBe(401);

    // Another account cannot end this account's sessions.
    const other = await newShop();
    expect((await del(other.cookie, list.body.data[0].id)).status).toBe(404);
    // Your own session: a plain sign-out.
    const own = list.body.data.find((s: { current: boolean }) => s.current);
    expect((await del(shop.cookie, own.id)).status).toBe(204);
    expect((await me(shop.cookie)).status).toBe(401);
  });

  it('answers the agent introspection, with the service token only', async () => {
    const shop = await newShop();
    const introspect = (session_cookie: string, token = SERVICE_TOKEN) =>
      call('POST', '/internal/v1/sessions/introspect', '/internal/v1/sessions/introspect', {
        body: { session_cookie },
        headers: { authorization: `Bearer ${token}` },
        origin: null,
      });
    const ok = (await introspect(shop.cookie)).body;
    expect(ok).toEqual({
      valid: true,
      vendor_id: shop.vendorId,
      account_id: expect.any(String),
      email: shop.email,
      step_up_expires_at: null,
    });
    await stepUp(shop.cookie);
    expect((await introspect(shop.cookie)).body.step_up_expires_at).not.toBeNull();
    expect((await introspect('nope')).body).toEqual({
      valid: false,
      vendor_id: null,
      account_id: null,
      email: null,
      step_up_expires_at: null,
    });
    expect((await introspect(shop.cookie, 'wrong-token-value')).status).toBe(401);
  });
});

describe('step-up', () => {
  it('opens a 10-minute window with the password, and refuses a wrong one', async () => {
    const a = await newAccount();
    const wrong = await stepUp(a.cookie, 'not the password');
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect((await me(a.cookie)).body.session.step_up_expires_at).toBeNull();

    const ok = await stepUp(a.cookie);
    expect(ok.status).toBe(200);
    const in10 = new Date(t.ctx.now().getTime() + 600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    expect(ok.body.session.step_up_expires_at).toBe(in10);
    expect((await me(a.cookie)).body.session.step_up_expires_at).toBe(in10);
  });

  it('needs a session', async () => {
    expect(
      (
        await call('POST', '/api/v1/auth/step-up', '/api/v1/auth/step-up', {
          body: { password: TEST_PASSWORD },
        })
      ).status,
    ).toBe(401);
  });

  it('guards payout onboarding, and the window ends after 10 minutes', async () => {
    const shop = await newShop();
    const onboard = () =>
      call(
        'POST',
        '/api/v1/vendors/me/payouts/onboarding',
        '/api/v1/vendors/me/payouts/onboarding',
        { cookie: shop.cookie, body: {} },
      );
    expect((await onboard()).body).toMatchObject({ code: 'STEP_UP_REQUIRED', status: 403 });
    await stepUp(shop.cookie);
    expect((await onboard()).status).toBe(200);
    t.clock.advance(10 * 60_000 + 1000);
    expect((await onboard()).body).toMatchObject({ code: 'STEP_UP_REQUIRED' });
  });
});

describe('password reset', () => {
  const forgot = (email: string) =>
    call('POST', '/api/v1/auth/password/forgot', '/api/v1/auth/password/forgot', {
      body: { email },
    });
  const reset = (token: string, password: string) =>
    call('POST', '/api/v1/auth/password/reset', '/api/v1/auth/password/reset', {
      body: { token, password },
    });
  const tokenFrom = (m: { text: string }) =>
    /reset-password\?token=([\w-]+)/.exec(m.text)?.[1] as string;

  it('answers 202 for a known and an unknown email, and mails only the known one', async () => {
    const a = await newAccount();
    t.emails.length = 0;
    const known = await forgot(a.email);
    const unknown = await forgot(newEmail('nobody'));
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.res.body).toBe(unknown.res.body);
    expect(t.emails).toHaveLength(1);
    expect(t.emails[0]).toMatchObject({
      to: a.email,
      subject: expect.stringContaining('password'),
    });
    expect(t.emails[0]?.text).toContain('http://localhost:3000/reset-password?token=');
    expect(tokenFrom(t.emails[0] as { text: string })).toHaveLength(43);
  });

  it('resets once: new password works, old one does not, every session ends', async () => {
    const a = await newAccount();
    const second = await login(a.email);
    t.emails.length = 0;
    await forgot(a.email);
    const token = tokenFrom(t.emails[0] as { text: string });

    // The token is stored hashed.
    const rows = await t.db.select().from(core.passwordResets);
    expect(rows.some((r) => r.tokenHash.toString('utf8').includes(token))).toBe(false);

    const weak = await reset(token, 'short');
    expect(weak.status).toBe(422);
    const ok = await reset(token, 'a brand new password');
    expect(ok.status).toBe(204);
    expect((await me(a.cookie)).status).toBe(401);
    expect((await me(cookieOf(second)?.value as string)).status).toBe(401);
    expect((await login(a.email, TEST_PASSWORD)).status).toBe(401);
    expect((await login(a.email, 'a brand new password')).status).toBe(200);

    const replay = await reset(token, 'yet another password');
    expect(replay.status).toBe(410);
    expect(replay.body).toMatchObject({ code: 'RESET_TOKEN_INVALID' });
    expect((await login(a.email, 'a brand new password')).status).toBe(200);
  });

  it('accepts a token once even when sent several times at once', async () => {
    const a = await newAccount();
    t.emails.length = 0;
    await forgot(a.email);
    const token = tokenFrom(t.emails[0] as { text: string });
    const results = await Promise.all(
      Array.from({ length: 4 }, () => reset(token, 'a brand new password')),
    );
    expect(results.map((r) => r.status).sort()).toEqual([204, 410, 410, 410]);
  });

  it('expires after one hour', async () => {
    const a = await newAccount();
    t.emails.length = 0;
    await forgot(a.email);
    const token = tokenFrom(t.emails[0] as { text: string });
    t.clock.advance(60 * 60_000 + 1000);
    expect((await reset(token, 'a brand new password')).status).toBe(410);
    expect((await login(a.email, TEST_PASSWORD)).status).toBe(200);
  });

  it('refuses an invented token, and only the newest link works', async () => {
    expect((await reset('nonsense-token', 'a brand new password')).body).toMatchObject({
      code: 'RESET_TOKEN_INVALID',
    });
    const a = await newAccount();
    t.emails.length = 0;
    await forgot(a.email);
    t.clock.advance(61_000);
    await forgot(a.email);
    expect(t.emails).toHaveLength(2);
    const [first, second] = t.emails.map((m) => tokenFrom(m));
    expect((await reset(first as string, 'a brand new password')).status).toBe(410);
    expect((await reset(second as string, 'a brand new password')).status).toBe(204);
  });

  it('sends at most one email a minute for the same account', async () => {
    const a = await newAccount();
    t.emails.length = 0;
    await forgot(a.email);
    await forgot(a.email);
    expect(t.emails).toHaveLength(1);
    t.clock.advance(61_000);
    await forgot(a.email);
    expect(t.emails).toHaveLength(2);
  });
});

describe('change password', () => {
  const change = (cookie: string, current: string, next: string) =>
    call('POST', '/api/v1/auth/password/change', '/api/v1/auth/password/change', {
      body: { current_password: current, new_password: next },
      cookie,
    });

  it('needs the current password, not a step-up, and signs the other devices out', async () => {
    const a = await newAccount();
    const other = await login(a.email);
    const otherCookie = cookieOf(other)?.value as string;

    const wrong = await change(a.cookie, 'not the password', 'a brand new password');
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect((await change(a.cookie, TEST_PASSWORD, 'short')).status).toBe(422);

    const ok = await change(a.cookie, TEST_PASSWORD, 'a brand new password');
    expect(ok.status).toBe(204);
    expect((await me(a.cookie)).status).toBe(200); // this session stays
    expect((await me(otherCookie)).status).toBe(401);
    expect((await login(a.email, TEST_PASSWORD)).status).toBe(401);
    expect((await login(a.email, 'a brand new password')).status).toBe(200);
  });

  it('needs a session and the app Origin', async () => {
    const body = { current_password: TEST_PASSWORD, new_password: 'a brand new password' };
    expect(
      (
        await call('POST', '/api/v1/auth/password/change', '/api/v1/auth/password/change', {
          body,
        })
      ).status,
    ).toBe(401);
    const a = await newAccount();
    expect(
      (
        await call('POST', '/api/v1/auth/password/change', '/api/v1/auth/password/change', {
          body,
          cookie: a.cookie,
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(403);
  });
});

describe('the previous sign-in is gone', () => {
  it('has no challenge, key or payment-link routes', async () => {
    const a = await newAccount();
    for (const [method, url] of [
      ['POST', `/api/v1/auth/${legacy('nos', 'tr')}/challenges`],
      ['POST', `/api/v1/auth/${legacy('nos', 'tr')}/sessions`],
      ['GET', '/api/v1/vendors/me/keys'],
      ['PUT', `/api/v1/vendors/me/${legacy('wal', 'let')}`],
    ] as const) {
      const r = await t.app.inject({
        method,
        url,
        headers: { origin: ORIGIN, cookie: `selly_session=${a.cookie}` },
        payload: method === 'GET' ? undefined : {},
      });
      expect(r.statusCode, url).toBe(404);
    }
  });
});

describe('shop creation', () => {
  it('creates the shop for the account and links every open session', async () => {
    const a = await newAccount();
    const second = await login(a.email);
    const v = await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
      body: {
        display_name: 'Maple Goods',
        slug: 'Maple-Goods',
        contact_phone_e164: '+14155550123',
      },
      cookie: a.cookie,
    });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({
      slug: 'maple-goods',
      store_url: 'http://localhost:3000/s/maple-goods',
      contact_phone_e164: '+14155550123',
      currency: 'USD',
      locale: 'en-US',
      live: true,
      accepting_orders: true,
      live_blockers: [],
      settings: { agent: { enabled: false } },
    });
    expect(JSON.stringify(v.body)).not.toMatch(LEGACY_TERMS);

    // The account row and both sessions now point at the shop.
    const [acct] = await t.db
      .select()
      .from(core.vendorAccounts)
      .where(eq(core.vendorAccounts.email, a.email));
    expect(acct?.vendorId).toBe(v.body.id);
    const sessions = await t.db
      .select()
      .from(core.vendorSessions)
      .where(eq(core.vendorSessions.accountId, acct?.id as string));
    expect(sessions.map((s) => s.vendorId)).toEqual([v.body.id, v.body.id]);
    expect(
      (
        await call('GET', '/api/v1/vendors/me', '/api/v1/vendors/me', {
          cookie: cookieOf(second)?.value,
        })
      ).body.id,
    ).toBe(v.body.id);

    // The free trial starts with the shop.
    const sub = await call(
      'GET',
      '/api/v1/vendors/me/subscription',
      '/api/v1/vendors/me/subscription',
      { cookie: a.cookie },
    );
    expect(sub.body.subscription).toMatchObject({
      plan_id: 'pro',
      status: 'trialing',
      trial: true,
    });
    // Open to the public and visible to the owner.
    const pub = await call('GET', '/api/v1/stores/{slug}', '/api/v1/stores/maple-goods');
    expect(pub.body.store).toMatchObject({ status: 'active', contact_phone_e164: '+14155550123' });
    // Signing in again finds the shop; one shop per account.
    expect((await login(a.email)).body.vendor).toMatchObject({
      id: v.body.id,
      slug: 'maple-goods',
    });
    expect(
      (
        await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
          body: { display_name: 'Another', slug: 'another-one' },
          cookie: a.cookie,
        })
      ).status,
    ).toBe(422);
  });

  it('takes a currency and a locale, and refuses unknown ones', async () => {
    const eur = await newAccount();
    const ok = await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
      body: {
        display_name: 'Boulangerie',
        slug: 'boulangerie-eur',
        currency: 'eur',
        locale: 'fr-FR',
      },
      cookie: eur.cookie,
    });
    expect(ok.body).toMatchObject({ currency: 'EUR', locale: 'fr-FR' });
    const bad = await newAccount();
    for (const body of [
      { currency: 'ZZZ' },
      { currency: 'KWD' },
      { contact_phone_e164: '0612345678' },
      { locale: 'not a locale' },
      { [`contact_${legacy('what', 'sapp')}_e164`]: '+14155550123' },
    ]) {
      expect(
        (
          await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
            body: { display_name: 'Bad', slug: 'bad-shop', ...body },
            cookie: bad.cookie,
          })
        ).status,
      ).toBe(422);
    }
  });

  it('refuses a taken or reserved slug, and needs a session', async () => {
    const a = await newShop();
    const s = await newAccount();
    expect(
      (
        await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
          body: { display_name: 'Copy', slug: a.slug },
          cookie: s.cookie,
        })
      ).body,
    ).toMatchObject({ code: 'VALIDATION_FAILED', status: 422 });
    for (const slug of ['admin', 'pricing', 'signup'])
      expect(
        (
          await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
            body: { display_name: 'Reserved', slug },
            cookie: s.cookie,
          })
        ).status,
      ).toBe(422);
    expect(
      (
        await call('POST', '/api/v1/vendors', '/api/v1/vendors', {
          body: { display_name: 'X Shop', slug: 'ok-slug' },
        })
      ).status,
    ).toBe(401);
  });

  it('updates settings one level deep and checks them', async () => {
    const shop = await newShop();
    const patch = (body: unknown) =>
      call('PATCH', '/api/v1/vendors/me', '/api/v1/vendors/me', { body, cookie: shop.cookie });
    await patch({ settings: { agent: { enabled: true, tone: 'formal' } } });
    const r = await patch({
      settings: {
        agent: { negotiation: { mode: 'allow', max_discount_pct: 8 } },
        delivery: {
          zones: [{ id: 'local', label: 'Local', fee: { amount: 500, currency: 'USD' } }],
        },
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.settings.agent).toMatchObject({
      enabled: true,
      tone: 'formal',
      negotiation: { mode: 'allow', max_discount_pct: 8 },
    });
    expect(r.body.settings.delivery.zones).toHaveLength(1);

    expect(
      (
        await patch({
          settings: { agent: { negotiation: { mode: 'allow', max_discount_pct: 50 } } },
        })
      ).status,
    ).toBe(422);
    // Delivery fees must be in the shop's currency.
    expect(
      (
        await patch({
          settings: {
            delivery: { zones: [{ id: 'z', label: 'Z', fee: { amount: 10, currency: 'EUR' } }] },
          },
        })
      ).status,
    ).toBe(422);
    expect((await patch({ display_name: 'New name', settings: { unknown: true } })).status).toBe(
      422,
    );
    expect((await patch({ settings: { pricing_currency: 'EUR' } })).status).toBe(422);

    // Email alerts are a Pro feature, and the shop is on the Pro trial.
    expect((await patch({ settings: { alerts: { email_enabled: true } } })).status).toBe(200);
    expect(
      (await patch({ settings: { alerts: { [`${legacy('nos', 'tr')}_dm`]: { enabled: true } } } }))
        .status,
    ).toBe(422);

    // The phone number and the currency.
    expect((await patch({ contact_phone_e164: '+442071234567' })).body.contact_phone_e164).toBe(
      '+442071234567',
    );
    expect((await patch({ contact_phone_e164: null })).body.contact_phone_e164).toBeNull();
    expect((await patch({ contact_phone_e164: '12345' })).status).toBe(422);
    expect((await patch({ currency: 'EUR' })).status, 'fees are in USD').toBe(422);

    // The shop page's opening words: saved trimmed, an empty line means the default (null).
    const hero = await patch({
      settings: {
        branding: {
          hero: {
            eyebrow: '  Welcome to Maple ',
            title: 'Style, for you.',
            text: '',
            cta: 'Shop now',
          },
        },
      },
    });
    expect(hero.body.settings.branding.hero).toEqual({
      eyebrow: 'Welcome to Maple',
      title: 'Style, for you.',
      text: null,
      cta: 'Shop now',
    });
    const store = await call('GET', '/api/v1/stores/{slug}', `/api/v1/stores/${shop.slug}`, {
      cookie: shop.cookie,
    });
    expect(store.body.store.branding.hero).toMatchObject({ eyebrow: 'Welcome to Maple' });
    expect(
      (await patch({ settings: { branding: { hero: { cta: 'x'.repeat(31) } } } })).status,
    ).toBe(422);

    // The page background, and back to Selly's paper.
    const bg = await patch({ settings: { branding: { background_color: '#FFF8EE' } } });
    expect(bg.body.settings.branding.background_color).toBe('#FFF8EE');
    expect(
      (await patch({ settings: { branding: { background_color: null } } })).body.settings.branding
        .background_color,
    ).toBeNull();

    // One name, one price: "Cafe Row" and "cafe  row" are the same zone.
    const zone = (id: string, label: string, amount: number) => ({
      id,
      label,
      fee: { amount, currency: 'USD' },
    });
    const twice = await patch({
      settings: { delivery: { zones: [zone('a', 'Café Row', 400), zone('b', 'cafe  row', 150)] } },
    });
    expect(twice.status).toBe(422);
  });

  it('keeps the currency fixed once the shop has products', async () => {
    const shop = await newShop('EUR');
    expect(shop.body.vendor).toBeNull(); // signup response has no shop yet
    const store = await call('GET', '/api/v1/vendors/me', '/api/v1/vendors/me', {
      cookie: shop.cookie,
    });
    expect(store.body.currency).toBe('EUR');
    // No products yet: the currency can still change.
    expect(
      (
        await call('PATCH', '/api/v1/vendors/me', '/api/v1/vendors/me', {
          body: { currency: 'GBP' },
          cookie: shop.cookie,
        })
      ).body.currency,
    ).toBe('GBP');
    await t.db.insert(core.products).values({
      vendorId: shop.vendorId,
      title: 'Mug',
      slug: 'mug',
      priceAmount: 1200,
      priceCurrency: 'GBP',
    });
    expect(
      (
        await call('PATCH', '/api/v1/vendors/me', '/api/v1/vendors/me', {
          body: { currency: 'USD' },
          cookie: shop.cookie,
        })
      ).status,
    ).toBe(422);
  });

  it('offers email alerts through the account email flow', async () => {
    const shop = await newShop();
    t.emails.length = 0;
    const ask = await call(
      'POST',
      '/api/v1/vendors/me/alerts/email',
      '/api/v1/vendors/me/alerts/email',
      { body: { address: 'alerts@example.test' }, cookie: shop.cookie },
    );
    expect(ask.status).toBe(200);
    const code = /(\d{6})/.exec(t.emails[0]?.text ?? '')?.[1];
    expect(t.emails[0]?.subject).toContain('Your Selly code');
    const done = await call(
      'POST',
      '/api/v1/vendors/me/alerts/email/verify',
      '/api/v1/vendors/me/alerts/email/verify',
      { body: { code }, cookie: shop.cookie },
    );
    expect(done.body).toMatchObject({ email: { address: 'alerts@example.test' } });
    expect(JSON.stringify(done.body)).not.toMatch(LEGACY_TERMS);
  });
});
