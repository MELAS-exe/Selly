import { DevShell } from '../../dev-shell';

export default function Page() {
  return (
    <DevShell title="Stripe Express dashboard">
      <p>With the real provider, the vendor sees balances, payouts and bank details here.</p>
      <a href="/app/payouts">Back to Selly</a>
    </DevShell>
  );
}
