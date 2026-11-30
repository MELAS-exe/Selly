import type { Metadata } from 'next';
import { Eyebrow, PageShell } from '@/components/brand/page-shell';

export const metadata: Metadata = {
  title: 'How payment works',
  description:
    'Paying an order on a Selly shop: a secure Stripe Checkout page, cards and local methods, a receipt by email.',
};

const STEPS = [
  [
    'Choose your items',
    'Add products to the cart, pick delivery or pickup and review the total in the shop’s currency.',
  ],
  [
    'Pay securely with Stripe',
    'You are sent to a Stripe Checkout page. Stripe shows the cards and local payment methods available for your country and the shop’s currency.',
  ],
  [
    'Get your receipt',
    'Once the payment goes through, the order page shows it as paid. Add your email on the order page to get a receipt, and the shop is notified at once.',
  ],
] as const;

export default function Page() {
  return (
    <PageShell>
      <article className="max-w-3xl mx-auto w-full px-6 md:px-12 py-16 md:py-24">
        <Eyebrow>Help</Eyebrow>
        <h1 className="pv-serif text-5xl md:text-6xl font-light leading-[1.05]">
          How payment <span className="italic text-[#8AAE4A]">works.</span>
        </h1>
        <ol className="mt-12 space-y-8">
          {STEPS.map(([title, body], i) => (
            <li key={title} className="flex gap-6">
              <span className="pv-serif italic text-4xl text-[#8AAE4A] leading-none tnum">
                {i + 1}
              </span>
              <div>
                <h2 className="pv-serif text-2xl mb-2">{title}</h2>
                <p className="pv-sans text-sm leading-relaxed text-black/65">{body}</p>
              </div>
            </li>
          ))}
        </ol>
        <p className="pv-sans text-sm leading-relaxed text-black/65 mt-12">
          Payments are handled by Stripe and go to the shop’s own Stripe account. Selly never sees
          your card details. If an order page says the payment expired, go back to it and try again.
          For anything else, contact the shop from its page.
        </p>
      </article>
    </PageShell>
  );
}
