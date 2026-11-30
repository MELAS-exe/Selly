import type { Metadata } from 'next';
import { Payouts } from '@/components/dashboard/pages/payouts';

export const metadata: Metadata = { title: 'Payouts' };

export default function Page() {
  return <Payouts />;
}
