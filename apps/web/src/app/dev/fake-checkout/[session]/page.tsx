'use client';

import { formatMoney } from '@selly/money';
import { use, useEffect, useState } from 'react';
import { buttonStyle, DevShell } from '../../dev-shell';

interface FakeSession {
  kind: 'order' | 'subscription';
  status: 'open' | 'paid' | 'expired';
  amount: number;
  currency: string;
  description: string;
  success_url: string;
  cancel_url: string;
}

/** The page the fake payment provider sends customers to (PAYMENT_PROVIDER=fake). Stripe's own page replaces it. */
export default function Page({ params }: { params: Promise<{ session: string }> }) {
  const { session } = use(params);
  const [s, setS] = useState<FakeSession | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const api = `/api/v1/dev/fake-checkout/${encodeURIComponent(session)}`;

  useEffect(() => {
    fetch(api, { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok)
          throw new Error(
            'This simulated checkout does not exist, or the payment provider is not "fake".',
          );
        setS((await r.json()) as FakeSession);
      })
      .catch((e: Error) => setError(e.message));
  }, [api]);

  async function pay() {
    if (!s) return;
    setBusy(true);
    const r = await fetch(`${api}/pay`, { method: 'POST' });
    if (!r.ok) {
      setBusy(false);
      setError('The payment could not be recorded.');
      return;
    }
    window.location.assign(s.success_url);
  }

  if (error) return <DevShell title="Checkout unavailable">{error}</DevShell>;
  if (!s) return <DevShell title="Checkout">Loading...</DevShell>;
  return (
    <DevShell title={s.description}>
      <p style={{ fontSize: 32, margin: '0 0 20px', fontWeight: 600 }}>
        {formatMoney(s.amount, s.currency)}
        {s.kind === 'subscription' && (
          <span style={{ fontSize: 14, fontWeight: 400 }}> per billing period</span>
        )}
      </p>
      {s.status === 'open' ? (
        <>
          <button type="button" style={buttonStyle} disabled={busy} onClick={pay}>
            {busy
              ? s.kind === 'subscription'
                ? 'Subscribing...'
                : 'Paying...'
              : s.kind === 'subscription'
                ? 'Subscribe (test)'
                : 'Pay now (test)'}
          </button>
          <p style={{ textAlign: 'center', marginTop: 12 }}>
            <a href={s.cancel_url}>Cancel</a>
          </p>
        </>
      ) : (
        <p>This checkout is {s.status}.</p>
      )}
    </DevShell>
  );
}
