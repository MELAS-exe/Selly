'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { buttonStyle, DevShell } from '../../dev-shell';

function Body() {
  const back = useSearchParams().get('return') ?? '/app/payouts';
  // Only come back to this site, whatever the query says.
  const safe = (() => {
    try {
      const u = new URL(back, window.location.origin);
      return u.origin === window.location.origin ? u.toString() : '/app/payouts';
    } catch {
      return '/app/payouts';
    }
  })();
  return (
    <DevShell title="Stripe account setup">
      <p>With the real provider, Stripe collects the vendor's identity and bank details here.</p>
      <button type="button" style={buttonStyle} onClick={() => window.location.assign(safe)}>
        Finish setup (test)
      </button>
    </DevShell>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Body />
    </Suspense>
  );
}
