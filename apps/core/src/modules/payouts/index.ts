import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireVendor } from '../auth/http';
import { requireStepUp } from '../auth/service';
import { findVendorById } from '../catalog/store';
import { currentPayouts, dashboardLink, startOnboarding } from './service';

const onboardingBody = z
  .strictObject({
    // ISO 3166-1 alpha-2. Only used when the Stripe account is created; it cannot change afterwards.
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
  })
  .optional();

const LINK_RATE = { rateLimit: { max: 10, timeWindow: '1 minute' } };

// The vendor's Stripe Connect account: state, onboarding and the Express dashboard (design.md section 4).
export const payoutsModule: FastifyPluginAsync = async (app) => {
  const ctx = () => app.ctx;

  app.get('/api/v1/vendors/me/payouts', async (req, reply) => {
    const s = await requireVendor(ctx(), req);
    reply.header('Cache-Control', 'no-store');
    return currentPayouts(ctx(), s.vendorId);
  });

  // Changing where the money goes is a sensitive action: the password again.
  app.post('/api/v1/vendors/me/payouts/onboarding', { config: LINK_RATE }, async (req) => {
    const s = await requireVendor(ctx(), req);
    requireStepUp(ctx(), s);
    const body = onboardingBody.parse(req.body);
    return startOnboarding(ctx(), await findVendorById(ctx(), s.vendorId), s, body?.country);
  });

  app.post('/api/v1/vendors/me/payouts/dashboard-link', { config: LINK_RATE }, async (req) => {
    const s = await requireVendor(ctx(), req);
    return dashboardLink(ctx(), s.vendorId);
  });
};
