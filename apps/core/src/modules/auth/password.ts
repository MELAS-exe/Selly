// Password hashing with scrypt from node:crypto (design.md section 4, requirements R2.2).
// The hash string carries its own parameters and salt, so the cost can be raised later without breaking old hashes:
//   scrypt$N=32768,r=8,p=3$<salt, base64url>$<key, base64url>
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

/** OWASP's scrypt guidance: N=2^15, r=8, p=3 (about 32 MiB per hash). */
export const PRODUCTION_PARAMS: ScryptParams = { N: 32_768, r: 8, p: 3 };
/** Fast enough for hundreds of sign-ups in a test run. Never used outside NODE_ENV=test. */
export const TEST_PARAMS: ScryptParams = { N: 1024, r: 8, p: 1 };

const KEY_LENGTH = 32;
const SALT_LENGTH = 16;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const derive = (password: string, salt: Buffer, { N, r, p }: ScryptParams, length: number) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      length,
      { N, r, p, maxmem: 256 * N * r * p },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });

export async function hashPassword(
  password: string,
  params: ScryptParams = PRODUCTION_PARAMS,
): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(password, salt, params, KEY_LENGTH);
  return `scrypt$N=${params.N},r=${params.r},p=${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

function parse(hash: string) {
  const [scheme, rawParams, salt, key] = hash.split('$');
  if (scheme !== 'scrypt' || !rawParams || !salt || !key) return null;
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(rawParams);
  if (!m) return null;
  const params = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) };
  // A stored hash is trusted, but a corrupted one must not make the process allocate gigabytes.
  if (params.N > 1 << 17 || params.N < 2 || (params.N & (params.N - 1)) !== 0) return null;
  if (params.r > 16 || params.p > 8) return null;
  return { params, salt: Buffer.from(salt, 'base64url'), key: Buffer.from(key, 'base64url') };
}

/** Constant-time comparison. A malformed stored hash never matches. */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const parsed = parse(hash);
  if (!parsed || parsed.key.length === 0) return false;
  const key = await derive(password, parsed.salt, parsed.params, parsed.key.length);
  return key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
}

const dummies = new Map<string, Promise<string>>();

/**
 * A real hash of a random password, to spend the same time on an unknown email as on a known one.
 * One per parameter set, made on first use.
 */
export function dummyHash(params: ScryptParams): Promise<string> {
  const key = `${params.N}:${params.r}:${params.p}`;
  let h = dummies.get(key);
  if (!h) {
    h = hashPassword(randomBytes(24).toString('base64url'), params);
    dummies.set(key, h);
  }
  return h;
}
