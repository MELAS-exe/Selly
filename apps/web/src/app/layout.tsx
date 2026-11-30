import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Selly', template: '%s | Selly' },
  description:
    'Chat-first online shops with an AI sales assistant. Share one link, get paid by card through Stripe.',
  openGraph: {
    type: 'website',
    siteName: 'Selly',
    title: 'Selly',
    description:
      'Chat-first online shops with an AI sales assistant. Share one link, get paid by card through Stripe.',
  },
  twitter: { card: 'summary_large_image', title: 'Selly' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#1f2a7c',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
