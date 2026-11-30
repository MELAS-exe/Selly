import Link from 'next/link';
import type { ReactNode } from 'react';
import { Eyebrow, PageShell } from '@/components/brand/page-shell';

/** The frame shared by the sign-in, sign-up and password pages: a short pitch on the left, the form on the right. */
export function AuthPage({
  eyebrow,
  title,
  accent,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  /** The last words of the title, set in italics. */
  accent: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <PageShell>
      <main className="px-6 md:px-12 max-w-7xl mx-auto w-full border-x border-[#1111111f] py-16 md:py-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-16 lg:gap-8 items-start">
          <div className="lg:col-span-5">
            <Eyebrow>{eyebrow}</Eyebrow>
            <h1 className="pv-serif text-5xl md:text-7xl font-light leading-[1.05] mb-8">
              {title} <span className="italic text-[#8AAE4A]">{accent}</span>
            </h1>
            <p className="pv-sans text-sm leading-relaxed text-black/70 max-w-sm">{lead}</p>
          </div>

          <div className="hidden lg:flex lg:col-span-1 justify-center self-stretch">
            <div className="w-px bg-[#1111111f]" />
          </div>

          <div className="lg:col-span-6 max-w-lg w-full">
            {children}
            <p className="pv-sans text-xs text-black/50 mt-10">
              Want to compare plans first?{' '}
              <Link href="/pricing" className="underline underline-offset-4 hover:text-[#173B32]">
                See pricing
              </Link>
              .
            </p>
          </div>
        </div>
      </main>
    </PageShell>
  );
}
