import type { Metadata } from 'next';
import { ResetPasswordForm } from '@/components/auth/auth-form';
import { AuthPage } from '@/components/auth/auth-page';

export const metadata: Metadata = {
  title: 'Choose a new password',
  robots: { index: false },
  // The token is in the address: keep it out of the Referer header.
  referrer: 'no-referrer',
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  const value = Array.isArray(token) ? token[0] : token;

  return (
    <AuthPage
      eyebrow="Password"
      title="Choose a new"
      accent="password"
      lead="Pick a password of at least 10 characters. Every device signed in to your account is signed out when you save."
    >
      <ResetPasswordForm token={value && value.length <= 512 ? value : null} />
    </AuthPage>
  );
}
