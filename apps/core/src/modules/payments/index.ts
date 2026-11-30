import type { FastifyPluginAsync } from 'fastify';
import { AppError } from '../../errors';
import { FakePaymentProvider } from './fake';
import { type StripeEventLike, WebhookSignatureError } from './provider';
import { handleStripeEvent, settleSession } from './webhooks';

// Stripe webhooks, and the fake checkout used in development (architecture.md 3.6, design.md section 4).
// Settlement itself lives in service.ts and is also driven by the reconciler (src/index.ts): a webhook only makes it
// faster, and is never trusted without its signature.
export const paymentsModule: FastifyPluginAsync = async (app) => {
  const ctx = () => app.ctx;

  // Its own plugin: the signature covers the exact bytes Stripe sent, so this route keeps the raw body. The parser
  // is scoped to this plugin and does not touch any other route.
  await app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    );

    // No cookie and no Origin check: Stripe is not a browser. The signature is the credential.
    scope.post('/api/v1/webhooks/stripe', async (req, reply) => {
      const raw = req.body;
      const signature = req.headers['stripe-signature'];
      if (!Buffer.isBuffer(raw) || typeof signature !== 'string') {
        throw new AppError('UNAUTHORIZED', 'A signed Stripe event is required.');
      }
      let event: StripeEventLike;
      try {
        event = ctx().payments.parseWebhook(raw, signature);
      } catch (err) {
        if (err instanceof WebhookSignatureError)
          throw new AppError('UNAUTHORIZED', 'The Stripe signature is not valid.');
        throw err;
      }
      const outcome = await handleStripeEvent(ctx(), event, ctx().payments.name);
      return reply.code(200).send({ received: true, duplicate: outcome === 'duplicate' });
    });
  });

  // The fake provider's "checkout page" is served by the web app at /dev/fake-checkout/<session>. It reads the
  // session here and pays it here. Only when PAYMENT_PROVIDER=fake, and never on a production deployment.
  const fake = ctx().payments;
  const devEnabled =
    fake instanceof FakePaymentProvider &&
    (ctx().config.NODE_ENV !== 'production' || ctx().config.ALLOW_DEV_SECRETS);
  if (devEnabled) {
    const provider = fake as FakePaymentProvider;
    app.get<{ Params: { session: string } }>(
      '/api/v1/dev/fake-checkout/:session',
      async (req, reply) => {
        const s = provider.session(req.params.session);
        if (!s) throw new AppError('NOT_FOUND', 'No such checkout session.');
        reply.header('Cache-Control', 'no-store');
        return s;
      },
    );
    app.post<{ Params: { session: string } }>(
      '/api/v1/dev/fake-checkout/:session/pay',
      async (req, reply) => {
        if (!provider.session(req.params.session))
          throw new AppError('NOT_FOUND', 'No such checkout session.');
        // A subscription session: the fake Stripe starts the subscription and "sends" the webhooks Stripe would.
        if (provider.session(req.params.session)?.kind === 'subscription') {
          const { events } = provider.activateSubscription(req.params.session);
          for (const e of events) await handleStripeEvent(ctx(), e, 'fake');
          return reply.send({ result: 'settled', session: provider.session(req.params.session) });
        }
        const { paymentIntentId } = provider.markPaid(req.params.session);
        const found = await provider.lookupCheckout(req.params.session);
        const result = await settleSession(ctx(), {
          provider: 'fake',
          sessionId: req.params.session,
          found: { ...found, paymentIntentId },
        });
        return reply.send({ result, session: provider.session(req.params.session) });
      },
    );
  }
};
