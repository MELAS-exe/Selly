// Vendor identity with an email and a password (design.md section 4, requirements R2).
// A session is a random cookie value stored only as a hash, valid 30 days and extended while it is used.
// A step-up is the password typed again, valid 10 minutes, required for payout onboarding and for ending the
// sessions of other devices. A reset token is random, stored as a hash, valid one hour and usable once.
import { randomBytes } from 'node:crypto';
import { core } from '@selly/db';
import { and, eq, gt, isNull, lt, ne } from '@selly/db/orm';
import type { Context, Database } from '../../context';
import { AppError } from '../../errors';
import { iso, sha256Hex } from '../../util';
import { audit } from '../events/outbox';
import {
  dummyHash,
  hashPassword,
  PRODUCTION_PARAMS,
  type ScryptParams,
  TEST_PARAMS,
  verifyPassword,
} from './password';

const { vendorSessions: vs, vendorAccounts: accounts, passwordResets: resets, vendors } = core;

export const SESSION_COOKIE = 'selly_session';
export const SESSION_TTL_MS = 30 * 86_400_000;
export const STEP_UP_TTL_MS = 10 * 60_000;
export const RESET_TTL_MS = 60 * 60_000;
/** One reset email per account per minute, whatever the visitor does. */
const RESET_COOLDOWN_MS = 60_000;
/** A session is extended at most once an hour, to keep reads cheap. */
const TOUCH_EVERY_MS = 3_600_000;

export type Session = typeof vs.$inferSelect;
export type Account = typeof accounts.$inferSelect;

const hashToken = (token: string) => Buffer.from(sha256Hex(token), 'hex');

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const paramsFor = (ctx: Pick<Context, 'config'>): ScryptParams =>
  ctx.config.NODE_ENV === 'test' ? TEST_PARAMS : PRODUCTION_PARAMS;

const invalidCredentials = () =>
  new AppError('INVALID_CREDENTIALS', 'Incorrect email or password.');

/** PostgreSQL 23505, whether the driver error is bare or wrapped (drizzle puts it in `cause`). */
const isUniqueViolation = (err: unknown): boolean => {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code === '23505') return true;
  }
  return false;
};

// ---------------------------------------------------------------------------------------------- accounts

export async function signUp(
  ctx: Context,
  input: { email: string; password: string; deviceLabel?: string | undefined },
) {
  const email = normalizeEmail(input.email);
  const taken = () =>
    new AppError('EMAIL_TAKEN', 'An account with this email already exists.', {
      errors: [{ field: 'email', message: 'Already registered' }],
    });
  const [existing] = await ctx.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.email, email));
  if (existing) throw taken();

  const passwordHash = await hashPassword(input.password, paramsFor(ctx));
  let account: Account;
  try {
    const [row] = await ctx.db
      .insert(accounts)
      .values({ email, passwordHash, lastLoginAt: ctx.now() })
      .returning();
    account = row as Account;
  } catch (err) {
    if (isUniqueViolation(err)) throw taken();
    throw err;
  }
  const { session, token } = await createSession(ctx, {
    accountId: account.id,
    vendorId: null,
    deviceLabel: input.deviceLabel,
  });
  return { account, session, token };
}

export async function logIn(
  ctx: Context,
  input: { email: string; password: string; deviceLabel?: string | undefined },
) {
  const email = normalizeEmail(input.email);
  const [account] = await ctx.db.select().from(accounts).where(eq(accounts.email, email));
  // An unknown email costs the same time as a wrong password, and gets the same answer.
  const ok = await verifyPassword(
    input.password,
    account?.passwordHash ?? (await dummyHash(paramsFor(ctx))),
  );
  if (!account || !ok) {
    ctx.log.info({ known: !!account }, 'sign-in refused');
    throw invalidCredentials();
  }
  const now = ctx.now();
  await ctx.db.update(accounts).set({ lastLoginAt: now }).where(eq(accounts.id, account.id));
  const { session, token } = await createSession(ctx, {
    accountId: account.id,
    vendorId: account.vendorId,
    deviceLabel: input.deviceLabel,
  });
  return { account, session, token };
}

export async function accountOf(db: Database, accountId: string): Promise<Account> {
  const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!a) throw new AppError('UNAUTHORIZED', 'Sign in to continue.');
  return a;
}

export const accountView = (a: Pick<Account, 'id' | 'email'>) => ({ id: a.id, email: a.email });

// ---------------------------------------------------------------------------------------------- sessions

export async function createSession(
  ctx: Pick<Context, 'db' | 'now'>,
  input: { accountId: string; vendorId: string | null; deviceLabel?: string | undefined },
) {
  const token = randomBytes(32).toString('base64url');
  const now = ctx.now();
  const [row] = await ctx.db
    .insert(vs)
    .values({
      accountId: input.accountId,
      vendorId: input.vendorId,
      tokenHash: hashToken(token),
      deviceLabel: input.deviceLabel ?? null,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    })
    .returning();
  return { session: row as Session, token };
}

/** The live session behind a cookie value, extended when it is used. Null when unknown, revoked or expired. */
export async function resolveSession(
  ctx: Pick<Context, 'db' | 'now'>,
  token: string | undefined,
  opts: { touch?: boolean } = {},
) {
  if (!token || token.length > 128) return null;
  const now = ctx.now();
  const [row] = await ctx.db
    .select()
    .from(vs)
    .where(and(eq(vs.tokenHash, hashToken(token)), isNull(vs.revokedAt), gt(vs.expiresAt, now)));
  if (!row) return null;
  if (opts.touch !== false && now.getTime() - row.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await ctx.db.update(vs).set({ lastSeenAt: now, expiresAt }).where(eq(vs.id, row.id));
    return { ...row, lastSeenAt: now, expiresAt };
  }
  return row;
}

export function stepUpExpiresAt(s: Session): Date | null {
  return s.stepUpAt ? new Date(s.stepUpAt.getTime() + STEP_UP_TTL_MS) : null;
}

export function requireStepUp(ctx: Pick<Context, 'now'>, s: Session) {
  const until = stepUpExpiresAt(s);
  if (!until || until <= ctx.now()) {
    throw new AppError(
      'STEP_UP_REQUIRED',
      'Confirm your password first: this action needs a password check made in the last 10 minutes.',
    );
  }
}

/** Re-entering the password opens a 10-minute window on this session. */
export async function stepUp(ctx: Context, session: Session, password: string) {
  const account = await accountOf(ctx.db, session.accountId);
  if (!(await verifyPassword(password, account.passwordHash))) {
    ctx.log.info({ sessionId: session.id }, 'step-up refused');
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect password.');
  }
  const now = ctx.now();
  const [row] = await ctx.db
    .update(vs)
    .set({ stepUpAt: now, lastSeenAt: now })
    .where(eq(vs.id, session.id))
    .returning();
  return row as Session;
}

export function sessionInfo(s: Session) {
  return {
    id: s.id,
    created_at: iso(s.createdAt) as string,
    expires_at: iso(s.expiresAt) as string,
    step_up_expires_at: iso(stepUpExpiresAt(s)),
  };
}

export async function vendorSummary(db: Database, vendorId: string | null) {
  if (!vendorId) return null;
  const [v] = await db.select().from(vendors).where(eq(vendors.id, vendorId));
  return v ? { id: v.id, display_name: v.displayName, slug: v.slug, status: v.status } : null;
}

export async function revokeSession(db: Database, id: string, now: Date) {
  await db
    .update(vs)
    .set({ revokedAt: now })
    .where(and(eq(vs.id, id), isNull(vs.revokedAt)));
}

/** Every session of the account, optionally keeping one. */
async function revokeAccountSessions(db: Database, accountId: string, now: Date, except?: string) {
  await db
    .update(vs)
    .set({ revokedAt: now })
    .where(
      and(
        eq(vs.accountId, accountId),
        isNull(vs.revokedAt),
        ...(except ? [ne(vs.id, except)] : []),
      ),
    );
}

/** Sessions of the same owner: the account. */
export const ownerScope = (s: Session) => eq(vs.accountId, s.accountId);

export async function listSessions(ctx: Context, s: Session) {
  const now = ctx.now();
  const rows = await ctx.db
    .select()
    .from(vs)
    .where(and(ownerScope(s), isNull(vs.revokedAt), gt(vs.expiresAt, now)));
  return rows
    .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
    .map((r) => ({
      id: r.id,
      device_label: r.deviceLabel,
      created_at: iso(r.createdAt) as string,
      last_seen_at: iso(r.lastSeenAt) as string,
      current: r.id === s.id,
    }));
}

// ---------------------------------------------------------------------------------------------- passwords

/**
 * Emails a reset link when the address has an account. The caller answers 202 either way, so the response says
 * nothing about which emails are registered. The email is sent in the background: its delay must not tell either.
 */
export async function requestPasswordReset(ctx: Context, rawEmail: string): Promise<void> {
  const email = normalizeEmail(rawEmail);
  const [account] = await ctx.db.select().from(accounts).where(eq(accounts.email, email));
  if (!account) return;
  const now = ctx.now();
  const [recent] = await ctx.db
    .select({ id: resets.id })
    .from(resets)
    .where(
      and(
        eq(resets.accountId, account.id),
        gt(resets.createdAt, new Date(now.getTime() - RESET_COOLDOWN_MS)),
      ),
    );
  if (recent) return;

  const token = randomBytes(32).toString('base64url');
  await ctx.db.transaction(async (tx) => {
    // Only the newest link works.
    await tx
      .update(resets)
      .set({ usedAt: now })
      .where(and(eq(resets.accountId, account.id), isNull(resets.usedAt)));
    await tx.insert(resets).values({
      accountId: account.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + RESET_TTL_MS),
      createdAt: now,
    });
    await audit(tx, { actor: `account:${account.id}`, action: 'password.reset_requested' });
  });

  const link = `${ctx.config.APP_BASE_URL}/reset-password?token=${token}`;
  if (!ctx.email) {
    ctx.log.warn(
      { accountId: account.id },
      'password reset requested but no email provider is set',
    );
    return;
  }
  void ctx.email
    .send({
      to: account.email,
      subject: 'Reset your Selly password',
      text: `Someone asked to reset the password of your Selly account.\n\nChoose a new password: ${link}\n\nThe link works once and expires in 1 hour. If this was not you, ignore this email: your password stays as it is.`,
      html: `<div style="font-family:Arial,sans-serif;color:#173b32;max-width:520px"><p>Someone asked to reset the password of your Selly account.</p><p><a href="${link}" style="display:inline-block;background:#173b32;color:#f6f4f0;padding:12px 18px;text-decoration:none">Choose a new password</a></p><p style="font-size:13px;color:#5c6f68">The link works once and expires in 1 hour. If this was not you, ignore this email: your password stays as it is.</p></div>`,
    })
    .catch((err) => ctx.log.warn({ err: String(err) }, 'password reset email not sent'));
}

/** Sets a new password with a reset token, once, and signs the account out everywhere. */
export async function resetPassword(ctx: Context, token: string, password: string) {
  const now = ctx.now();
  const invalid = () =>
    new AppError('RESET_TOKEN_INVALID', 'This reset link was already used or has expired.');
  if (token.length > 128) throw invalid();
  const passwordHash = await hashPassword(password, paramsFor(ctx));
  await ctx.db.transaction(async (tx) => {
    // One conditional update claims the token: a replay, or two requests racing, find nothing.
    const [claimed] = await tx
      .update(resets)
      .set({ usedAt: now })
      .where(
        and(
          eq(resets.tokenHash, hashToken(token)),
          isNull(resets.usedAt),
          gt(resets.expiresAt, now),
        ),
      )
      .returning();
    if (!claimed) throw invalid();
    await tx.update(accounts).set({ passwordHash }).where(eq(accounts.id, claimed.accountId));
    await revokeAccountSessions(tx, claimed.accountId, now);
    await audit(tx, { actor: `account:${claimed.accountId}`, action: 'password.reset' });
  });
}

/** The current password is the proof; no step-up needed. The other devices are signed out. */
export async function changePassword(
  ctx: Context,
  session: Session,
  input: { currentPassword: string; newPassword: string },
) {
  const account = await accountOf(ctx.db, session.accountId);
  if (!(await verifyPassword(input.currentPassword, account.passwordHash))) {
    ctx.log.info({ sessionId: session.id }, 'password change refused');
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect current password.');
  }
  const passwordHash = await hashPassword(input.newPassword, paramsFor(ctx));
  const now = ctx.now();
  await ctx.db.transaction(async (tx) => {
    await tx.update(accounts).set({ passwordHash }).where(eq(accounts.id, account.id));
    await revokeAccountSessions(tx, account.id, now, session.id);
    await audit(tx, { actor: `account:${account.id}`, action: 'password.changed' });
  });
}

/** Reset links are useless a day after they expire. */
export async function purgeOldPasswordResets(db: Database, now: Date) {
  await db.delete(resets).where(lt(resets.expiresAt, new Date(now.getTime() - 86_400_000)));
}
