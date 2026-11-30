// The demo pay button of the checkout (public demo only): asks the fake wallets of the demo service to pay this
// order's invoice, as a customer's wallet would. Off unless DEMO_WALLET_URL is set, which only the demo stack of
// docker-compose.yml does. The invoice is read from core by the order's token, so only that order's invoice is paid,
// and the order turns paid the usual way, when the wallet tells core.
import { getCheckout } from '@/lib/core';

export const dynamic = 'force-dynamic';

const WALLET = process.env.DEMO_WALLET_URL;

export async function POST(req: Request) {
  if (!WALLET) return new Response(null, { status: 404 });
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === 'string' ? body.token : '';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) return Response.json({ paid: false }, { status: 400 });

  const view = await getCheckout(token).catch(() => null);
  if (!view?.invoice || view.invoice.status !== 'pending')
    return Response.json({ paid: false }, { status: 409 });

  const res = await fetch(`${WALLET}/pay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref: view.invoice.payment_hash }),
  }).catch(() => null);
  return Response.json({ paid: res?.ok === true }, { status: res?.ok ? 200 : 502 });
}
