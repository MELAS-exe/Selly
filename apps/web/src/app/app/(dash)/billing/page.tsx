import type { Metadata } from 'next';
import { Billing } from '@/components/dashboard/pages/billing';

export const metadata: Metadata = { title: 'Billing' };

export default function Page() {
  return <Billing />;
}
