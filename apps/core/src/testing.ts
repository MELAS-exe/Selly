// Test helpers for other packages: import from '@selly/core/testing' (add "@selly/core": "workspace:*" to
// devDependencies). They run core in-process on PGlite with a fake payment provider and a clock the test controls.
// Never import this from production code.
import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import { hashPassword, TEST_PARAMS } from './modules/auth/password';
import { createSession } from './modules/auth/service';
import type { TestApp } from './test-helpers';

export { assertContract } from './contract';
export { dispatchOnce, signEvent } from './modules/events/dispatcher';
export {
  reconcileLateOnce,
  reconcileOnce,
  settlePayment,
} from './modules/payments/service';
export { handleStripeEvent } from './modules/payments/webhooks';
export { runSubscriptionJob } from './modules/subscriptions/billing';
export { reconcileSubscriptions } from './modules/subscriptions/stripe-billing';
export {
  createShop,
  createTestApp,
  idemKey,
  LEGACY_TERMS,
  orderPayload,
  payOrder,
  placeOrder,
  SERVICE_TOKEN,
  signUp,
  signUpVendor,
  startCheckout,
  type TestApp,
} from './test-helpers';

/**
 * A signed-in vendor session for `vendorId`, as signing in would create it. Returns the cookie value (send it as
 * `selly_session=<value>`) and the account. Use it to test routes that check sessions through
 * POST /internal/v1/sessions/introspect.
 */
export async function createVendorSession(
  t: TestApp,
  vendorId: string,
  opts: { email?: string; deviceLabel?: string } = {},
) {
  const [linked] = await t.db
    .select()
    .from(core.vendorAccounts)
    .where(eq(core.vendorAccounts.vendorId, vendorId));
  const account =
    linked ??
    (
      await t.db
        .insert(core.vendorAccounts)
        .values({
          email: opts.email ?? `${vendorId}@example.test`,
          passwordHash: await hashPassword('correct horse battery', TEST_PARAMS),
          vendorId,
        })
        .returning()
    )[0];
  const { session, token } = await createSession(t.ctx, {
    accountId: (account as { id: string }).id,
    vendorId,
    deviceLabel: opts.deviceLabel ?? 'test',
  });
  return {
    cookie: token,
    sessionId: session.id,
    accountId: (account as { id: string }).id,
    email: (account as { email: string }).email,
  };
}
