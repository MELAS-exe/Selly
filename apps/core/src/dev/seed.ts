// Demo data so the web and agent developers have a shop to work against: SEED_DEMO=true.
import { core } from '@selly/db';
import { eq } from '@selly/db/orm';
import type { Database } from '../context';
import { hashPassword } from '../modules/auth/password';

export const DEMO_SLUG = 'maple-and-co';
/** The demo shop's owner. Development only: SEED_DEMO must stay off in production. */
export const DEMO_EMAIL = 'demo@selly.example';
export const DEMO_PASSWORD = 'demo-password-123';

export async function seedDemo(db: Database) {
  const [existing] = await db.select().from(core.vendors).where(eq(core.vendors.slug, DEMO_SLUG));
  if (existing) return existing.id;

  const [vendor] = await db
    .insert(core.vendors)
    .values({
      displayName: 'Maple & Co',
      slug: DEMO_SLUG,
      contactPhoneE164: '+14155550123',
      currency: 'USD',
      locale: 'en-US',
      settings: {
        delivery: {
          zones: [
            { id: 'local', label: 'Local delivery', fee: { amount: 500, currency: 'USD' } },
            { id: 'express', label: 'Express', fee: { amount: 1500, currency: 'USD' } },
          ],
          pickup: { available: true, address_text: '12 Market Street, stall 4' },
        },
        hours: [{ days: 'Mon-Fri', open: '09:00', close: '19:00' }],
        agent: {
          enabled: true,
          tone: 'friendly',
          negotiation: { mode: 'allow', max_discount_pct: 10 },
        },
        branding: {
          logo_key: null,
          primary_color: '#173B32',
          accent_color: '#8AAE4A',
          banner: {
            text: 'Free local delivery this week.',
            href: null,
          },
        },
      },
    })
    .returning();
  const vendorId = (vendor as { id: string }).id;

  await db.insert(core.vendorAccounts).values({
    email: DEMO_EMAIL,
    passwordHash: await hashPassword(DEMO_PASSWORD),
    vendorId,
  });

  // A year of Pro, so the shop is open and the agent has a quota (architecture.md section 3.7).
  const now = new Date();
  await db.insert(core.subscriptions).values({
    vendorId,
    planId: 'pro',
    status: 'active',
    currentPeriodStart: now,
    currentPeriodEnd: new Date(now.getTime() + 365 * 86_400_000),
  });

  const categoryDefs = [
    { slug: 'dresses', name: 'Dresses', position: 0 },
    { slug: 'shoes', name: 'Shoes', position: 1 },
    { slug: 'bags', name: 'Bags', position: 2 },
  ];
  const categoryRows = await db
    .insert(core.categories)
    .values(
      categoryDefs.map((c) => ({ vendorId, name: c.name, slug: c.slug, position: c.position })),
    )
    .returning();
  const categoryIdBySlug = new Map(
    categoryRows.map((c) => [(c as { slug: string }).slug, (c as { id: string }).id]),
  );

  const catalog = [
    {
      title: 'Black wrap dress',
      slug: 'black-wrap-dress',
      category: 'dresses',
      price: 7900,
      sizes: { '38': 4, '40': 6, '42': 3 },
      color: 'black',
      description: 'Cotton wrap dress, midi length, fully lined.',
    },
    {
      title: 'White sneakers',
      slug: 'white-sneakers',
      category: 'shoes',
      price: 9900,
      sizes: { '40': 5, '41': 5, '42': 5, '43': 5, '44': 5 },
      color: null,
      description: 'Canvas sneakers with a light sole.',
    },
    {
      title: 'Leather tote',
      slug: 'leather-tote',
      category: 'bags',
      price: 12900,
      sizes: {},
      color: 'brown',
      description: 'Handmade leather tote bag.',
    },
  ];
  for (const c of catalog) {
    const [p] = await db
      .insert(core.products)
      .values({
        vendorId,
        title: c.title,
        slug: c.slug,
        categoryId: categoryIdBySlug.get(c.category) ?? null,
        description: c.description,
        priceAmount: c.price,
        priceCurrency: 'USD',
      })
      .returning();
    const productId = (p as { id: string }).id;
    const sizes = Object.entries(c.sizes);
    const colorOpt: Record<string, string> = c.color ? { color: c.color } : {};
    const variants = sizes.length
      ? sizes.map(([size, n]) => ({ productId, options: { size, ...colorOpt }, onHand: n }))
      : [{ productId, options: colorOpt, onHand: 8 }];
    await db.insert(core.productVariants).values(variants);
  }
  return vendorId;
}
