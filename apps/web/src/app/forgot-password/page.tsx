import type { Metadata } from 'next';
import { ForgotPasswordForm } from '@/components/auth/auth-form';
import { AuthPage } from '@/components/auth/auth-page';

export const metadata: Metadata = {
  title: 'Reset your password',
  robots: { index: false },
};

export default function ForgotPasswordPage() {
  return (
    <AuthPage
      eyebrow="Password"
      title="Forgot your"
      accent="password?"
      lead="Enter the email you signed up with. If it matches an account, we send a link to choose a new password. The link works for one hour."
    >
      <ForgotPasswordForm />
    </AuthPage>
  );
}
