import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth/auth-form';
import { AuthPage } from '@/components/auth/auth-page';
import { safeNext } from '@/lib/onboarding';

export const metadata: Metadata = {
  title: 'Sign in',
  description: 'Sign in to your Selly shop with your email and password.',
  robots: { index: false },
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const target = safeNext(Array.isArray(next) ? next[0] : next);

  return (
    <AuthPage
      eyebrow="Sign in"
      title="Open your"
      accent="shop"
      lead="Sign in with your email and password to manage your orders, your catalog and your payouts."
    >
      <AuthForm mode="login" next={target} />
    </AuthPage>
  );
}
