import type { Metadata } from 'next';
import { AuthForm } from '@/components/auth/auth-form';
import { AuthPage } from '@/components/auth/auth-page';
import { safeNext } from '@/lib/onboarding';

export const metadata: Metadata = {
  title: 'Create your account',
  description: 'Create a Selly account with your email and a password, then open your shop.',
  robots: { index: false },
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const target = safeNext(Array.isArray(next) ? next[0] : next);

  return (
    <AuthPage
      eyebrow="Create your account"
      title="Start your"
      accent="shop"
      lead="An email and a password are all you need. Next you name your shop, choose its currency and add a first product. Your free trial starts with the shop."
    >
      <AuthForm mode="signup" next={target} />
    </AuthPage>
  );
}
