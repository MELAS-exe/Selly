import { core } from '@selly/db';
import { and, eq } from '@selly/db/orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../errors';
import { iso } from '../../util';
import { isUuid } from '../catalog/store';
import { checkOrigin, clearSessionCookie, requireSession, setSessionCookie } from './http';
import { PASSWORD_MAX, PASSWORD_MIN } from './password';
import {
  accountOf,
  accountView,
  changePassword,
  listSessions,
  logIn,
  ownerScope,
  requestPasswordReset,
  requireStepUp,
  resetPassword,
  resolveSession,
  revokeSession,
  sessionInfo,
  signUp,
  stepUp,
  stepUpExpiresAt,
  vendorSummary,
} from './service';

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const newPassword = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`);
const deviceLabel = z.string().trim().min(1).max(60).optional();

const signupBody = z.strictObject({ email, password: newPassword, device_label: deviceLabel });
// A login may carry any password: its length is checked against the hash, not against today's policy.
const loginBody = z.strictObject({
  email: z.string().trim().max(254),
  password: z.string().min(1).max(PASSWORD_MAX),
  device_label: deviceLabel,
});
const stepUpBody = z.strictObject({ password: z.string().min(1).max(PASSWORD_MAX) });
const forgotBody = z.strictObject({ email: z.string().trim().max(254) });
const resetBody = z.strictObject({ token: z.string().min(1).max(128), password: newPassword });
const changeBody = z.strictObject({
  current_password: z.string().min(1).max(PASSWORD_MAX),
  new_password: newPassword,
});
const introspectBody = z.strictObject({ session_cookie: z.string().max(128) });

/** Per IP: enough for a person signing in, not for a script guessing passwords. */
export const AUTH_RATE = { rateLimit: { max: 20, timeWindow: '1 minute' } };

// Sign-up, sign-in, step-up, password reset and sessions (design.md section 4).
export const authModule: FastifyPluginAsync = async (app) => {
  const ctx = () => app.ctx;

  app.post('/api/v1/auth/signup', { config: AUTH_RATE }, async (req, reply) => {
    checkOrigin(ctx(), req);
    const body = signupBody.parse(req.body);
    const { account, session, token } = await signUp(ctx(), {
      email: body.email,
      password: body.password,
      deviceLabel: body.device_label,
    });
    setSessionCookie(ctx(), reply, token);
    return reply
      .code(201)
      .send({ session: sessionInfo(session), account: accountView(account), vendor: null });
  });

  app.post('/api/v1/auth/login', { config: AUTH_RATE }, async (req, reply) => {
    checkOrigin(ctx(), req);
    const body = loginBody.parse(req.body);
    const { account, session, token } = await logIn(ctx(), {
      email: body.email,
      password: body.password,
      deviceLabel: body.device_label,
    });
    setSessionCookie(ctx(), reply, token);
    return {
      session: sessionInfo(session),
      account: accountView(account),
      vendor: await vendorSummary(ctx().db, session.vendorId),
    };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const s = await requireSession(ctx(), req);
    await revokeSession(ctx().db, s.id, ctx().now());
    clearSessionCookie(ctx(), reply);
    return reply.code(204).send();
  });

  app.get('/api/v1/auth/me', async (req) => {
    const s = await requireSession(ctx(), req);
    return {
      session: sessionInfo(s),
      account: accountView(await accountOf(ctx().db, s.accountId)),
      vendor: await vendorSummary(ctx().db, s.vendorId),
    };
  });

  app.post('/api/v1/auth/step-up', { config: AUTH_RATE }, async (req) => {
    const s = await requireSession(ctx(), req);
    const { password } = stepUpBody.parse(req.body);
    return { session: sessionInfo(await stepUp(ctx(), s, password)) };
  });

  app.post('/api/v1/auth/password/forgot', { config: AUTH_RATE }, async (req, reply) => {
    checkOrigin(ctx(), req);
    const { email: address } = forgotBody.parse(req.body);
    await requestPasswordReset(ctx(), address);
    return reply.code(202).send();
  });

  app.post('/api/v1/auth/password/reset', { config: AUTH_RATE }, async (req, reply) => {
    checkOrigin(ctx(), req);
    const body = resetBody.parse(req.body);
    await resetPassword(ctx(), body.token, body.password);
    clearSessionCookie(ctx(), reply);
    return reply.code(204).send();
  });

  app.post('/api/v1/auth/password/change', { config: AUTH_RATE }, async (req, reply) => {
    const s = await requireSession(ctx(), req);
    const body = changeBody.parse(req.body);
    await changePassword(ctx(), s, {
      currentPassword: body.current_password,
      newPassword: body.new_password,
    });
    return reply.code(204).send();
  });

  app.get('/api/v1/auth/sessions', async (req) => {
    const s = await requireSession(ctx(), req);
    return { data: await listSessions(ctx(), s) };
  });

  // Ending your own session is a sign-out; ending another device's needs the password again.
  app.delete<{ Params: { id: string } }>('/api/v1/auth/sessions/:id', async (req, reply) => {
    const s = await requireSession(ctx(), req);
    if (!isUuid(req.params.id)) throw new AppError('NOT_FOUND', 'No such session.');
    const [target] = await ctx()
      .db.select({ id: core.vendorSessions.id })
      .from(core.vendorSessions)
      .where(and(eq(core.vendorSessions.id, req.params.id), ownerScope(s)));
    if (!target) throw new AppError('NOT_FOUND', 'No such session.');
    if (target.id !== s.id) requireStepUp(ctx(), s);
    await revokeSession(ctx().db, target.id, ctx().now());
    if (target.id === s.id) clearSessionCookie(ctx(), reply);
    return reply.code(204).send();
  });

  // For the agent's inbox and assistant: one session system (design.md section 4).
  app.post('/internal/v1/sessions/introspect', async (req) => {
    const { session_cookie } = introspectBody.parse(req.body);
    const s = await resolveSession(ctx(), session_cookie, { touch: false });
    const account = s ? await accountOf(ctx().db, s.accountId) : null;
    return {
      valid: !!s,
      vendor_id: s?.vendorId ?? null,
      account_id: s?.accountId ?? null,
      email: account?.email ?? null,
      step_up_expires_at: s ? iso(stepUpExpiresAt(s)) : null,
    };
  });
};
