// Smoke test of email and password sign-in against a running core: node scripts/signin-smoke.mjs http://localhost:4000
// Signs up with a fresh email, creates a shop, reads it back, checks that a wrong password and an unknown email get
// the same answer, and that logout ends the session.
const base = process.argv[2] ?? 'http://localhost:4000';
const origin = process.env.APP_BASE_URL ?? 'http://localhost:3000';
const email = `smoke-${Date.now()}@example.test`;
const password = 'smoke test password';
let cookie = '';

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const set = res.headers.get('set-cookie');
  if (set?.startsWith('selly_session=')) cookie = set.split(';')[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, set };
}

const up = await call('POST', '/api/v1/auth/signup', {
  email,
  password,
  device_label: 'smoke test',
});
console.log(
  'sign-up',
  up.status,
  up.body.account?.email,
  'cookie flags:',
  up.set
    ?.split(';')
    .slice(1)
    .map((x) => x.trim())
    .join(', '),
);
const slug = `smoke-${Date.now().toString(36)}`;
const v = await call('POST', '/api/v1/vendors', { display_name: 'Smoke Shop', slug });
console.log(
  'create shop',
  v.status,
  v.body.slug,
  v.body.currency,
  'blockers',
  v.body.live_blockers,
);
const me = await call('GET', '/api/v1/auth/me');
console.log('me', me.status, me.body.vendor?.id === v.body.id ? 'same shop' : 'MISMATCH');

cookie = '';
const wrong = await call('POST', '/api/v1/auth/login', { email, password: 'not the password' });
const unknown = await call('POST', '/api/v1/auth/login', { email: `nobody-${email}`, password });
console.log(
  'wrong password',
  wrong.status,
  wrong.body.code,
  '| unknown email',
  unknown.status,
  unknown.body.code,
  wrong.body.detail === unknown.body.detail ? '(same message)' : 'MESSAGES DIFFER',
);
const login = await call('POST', '/api/v1/auth/login', { email, password });
console.log('login', login.status, 'shop', login.body.vendor?.slug);
const out = await call('POST', '/api/v1/auth/logout');
const after = await call('GET', '/api/v1/auth/me');
console.log('logout', out.status, 'then me', after.status);
