'use client';

// The live part of the checkout (design.md sections 4 and 6): the amount, an optional email for the receipt and a
// "Pay securely with Stripe" button. The button asks core for a Checkout Session (POST /checkout/{token}/session) and
// sends the customer to Stripe. On return (?paid=1 or ?cancelled=1) the order's status comes from core's SSE stream
// (/checkout/{token}/events), with a slow poll of /status when the stream drops. The order is paid when the Stripe
// webhook reaches core, which can be a few seconds after the redirect: the page waits and shows the success sequence.

import { useCallback, useEffect, useState } from 'react';
import { PaymentSuccess } from '@/components/motion/payment-success';
import { Check, RefreshCcw } from '@/components/storefront/draft-icons';
import type { CheckoutSession, CheckoutView, OrderStatus, PaymentStatus } from '@/lib/types';
import { useLang, useMoney, useT } from '../lang';

type Live = {
  status: OrderStatus;
  payment: PaymentStatus | null;
  paidAt: string | null;
  fulfilledAt: string | null;
};

type StatusBody = {
  status: OrderStatus;
  payment?: { status: PaymentStatus | null } | null;
  payment_status?: PaymentStatus | null;
  paid_at?: string | null;
  fulfilled_at?: string | null;
};

const POLL_MS = 3000;
/** How long the page keeps waiting for the webhook after the customer comes back from Stripe. */
const WAIT_MS = 3 * 60_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function CheckoutLive({ view }: { view: CheckoutView }) {
  const { money } = useMoney();
  const t = useT();
  const { order } = view;
  const [live, setLive] = useState<Live>({
    status: order.status,
    payment: view.payment?.status ?? null,
    paidAt: order.paid_at,
    fulfilledAt: order.fulfilled_at,
  });
  const [email, setEmail] = useState(order.customer_email ?? '');
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Set when core answers CHECKOUT_EXPIRED: the order itself is gone, a new session cannot help.
  const [orderGone, setOrderGone] = useState(order.status === 'expired');
  // Back from Stripe: 'paid' (success_url) or 'cancelled' (cancel_url), read once on the client.
  const [back, setBack] = useState<'paid' | 'cancelled' | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const token = order.public_token;
  const paid = live.status === 'paid' || live.status === 'fulfilled';
  const done = paid || live.status === 'cancelled' || orderGone;
  const waiting = back === 'paid' && !paid && !gaveUp && live.payment !== 'expired';
  // Already paid when the page opened (the order page, days later): nothing to wait for.
  const [paidOnArrival] = useState(order.status === 'paid' || order.status === 'fulfilled');

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setBack(q.get('paid') === '1' ? 'paid' : q.get('cancelled') === '1' ? 'cancelled' : null);
  }, []);

  const apply = useCallback((d: StatusBody) => {
    setLive({
      status: d.status,
      payment: d.payment?.status ?? d.payment_status ?? null,
      paidAt: d.paid_at ?? null,
      fulfilledAt: d.fulfilled_at ?? null,
    });
    if (d.status === 'expired') setOrderGone(true);
  }, []);

  // Listen for the payment while the customer is back from Stripe (or still on the page): SSE first, and a poll of
  // /status if the stream errors.
  useEffect(() => {
    if (done || (back !== 'paid' && order.status !== 'pending_payment')) return;
    let poll: ReturnType<typeof setInterval> | undefined;
    const startPoll = () => {
      if (poll) return;
      poll = setInterval(async () => {
        const res = await fetch(`/api/v1/checkout/${encodeURIComponent(token)}/status`, {
          cache: 'no-store',
        }).catch(() => null);
        if (res?.ok) apply(await res.json());
      }, POLL_MS);
    };
    let es: EventSource | null = null;
    if ('EventSource' in window) {
      es = new EventSource(`/api/v1/checkout/${encodeURIComponent(token)}/events`);
      es.addEventListener('status', (e) => apply(JSON.parse((e as MessageEvent).data)));
      es.onerror = () => {
        es?.close();
        startPoll();
      };
    } else startPoll();
    return () => {
      es?.close();
      if (poll) clearInterval(poll);
    };
  }, [token, done, back, order.status, apply]);

  // Stop waiting after a while: the customer can refresh, the payment is not lost.
  useEffect(() => {
    if (back !== 'paid' || paid) return;
    const id = setTimeout(() => setGaveUp(true), WAIT_MS);
    return () => clearTimeout(id);
  }, [back, paid]);

  const emailOk = email.trim() === '' || EMAIL.test(email.trim());

  async function pay() {
    if (!emailOk) return;
    setStarting(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/v1/checkout/${encodeURIComponent(token)}/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify(email.trim() ? { customer_email: email.trim() } : {}),
      });
      if (!res.ok) {
        const p = (await res.json().catch(() => null)) as { code?: string } | null;
        if (p?.code === 'CHECKOUT_EXPIRED') setOrderGone(true);
        else
          setProblem(
            p?.code === 'PAYMENT_UNAVAILABLE'
              ? t(
                  'Cette boutique ne peut pas encore encaisser de paiements. Écrivez-lui pour commander.',
                  'This shop can’t take payments yet. Please contact the shop to order.',
                )
              : p?.code === 'OUT_OF_STOCK' || p?.code === 'INSUFFICIENT_STOCK'
                ? t(
                    'Un article n’est plus disponible. Demandez au vendeur.',
                    'An item is no longer available. Ask the seller.',
                  )
                : t(
                    'Impossible d’ouvrir la page de paiement. Réessayez.',
                    'Could not open the payment page. Try again.',
                  ),
          );
        setStarting(false);
        return;
      }
      const session = (await res.json()) as CheckoutSession;
      // Stay in the "starting" state: the browser is leaving for Stripe.
      window.location.assign(session.checkout_url);
    } catch {
      setProblem(t('Erreur réseau. Réessayez.', 'Network error. Please try again.'));
      setStarting(false);
    }
  }

  if (live.status === 'cancelled')
    return (
      <Panel>
        <p className="sf-serif text-3xl">
          {t('Cette commande a été annulée.', 'This order was cancelled.')}
        </p>
        <p className="mt-3 text-d-ink-soft">
          {t(
            'Rien n’a été payé. Vous pouvez repasser commande depuis la boutique.',
            'Nothing was paid. You can order again from the shop.',
          )}
        </p>
        <a href={`/s/${view.store.slug}`} className="sf-btn sf-btn-primary mt-6">
          {t('Retour à la boutique', 'Back to the shop')}
        </a>
      </Panel>
    );

  if (orderGone && !paid)
    return (
      <Panel>
        <p className="sf-serif text-3xl">
          {t('Cette commande a expiré.', 'This order has expired.')}
        </p>
        <p className="mt-3 text-d-ink-soft">
          {t(
            'Rien n’a été payé. Vous pouvez repasser commande depuis la boutique.',
            'Nothing was paid. You can order again from the shop.',
          )}
        </p>
        <a href={`/s/${view.store.slug}`} className="sf-btn sf-btn-primary mt-6">
          {t('Retour à la boutique', 'Back to the shop')}
        </a>
      </Panel>
    );

  const sessionExpired = live.payment === 'expired' && !paid;

  return (
    <>
      <h1 className="sf-serif mt-3 mb-8 text-[2.75rem] leading-[1.02] sm:text-6xl">
        {paid ? (
          <>
            {t('Merci,', 'Thank you,')}{' '}
            <em className="text-[var(--sf-accent-text)]">{t('c’est réglé.', 'it’s paid.')}</em>
          </>
        ) : (
          <>
            {t('Plus qu’un geste,', 'One more tap,')}{' '}
            <em className="text-[var(--sf-accent-text)]">
              {t('et c’est à vous.', 'and it’s yours.')}
            </em>
          </>
        )}
      </h1>
      <Panel>
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <p className="sf-eyebrow">{paid ? t('Payé', 'Paid') : t('À payer', 'To pay')}</p>
            <p className="sf-figure mt-1 text-5xl leading-none">
              {money(order.total.amount, order.total.currency)}
            </p>
          </div>
        </div>

        {(paid || waiting) && (
          <div className="mt-8 flex flex-col items-center">
            {/* One stage for both states, so the waiting ring turns into the check when the payment lands. */}
            <PaymentSuccess
              paid={paid}
              message={
                live.status === 'fulfilled'
                  ? t(
                      `Commande ${order.number} remise. Merci !`,
                      `Order ${order.number} handed over. Thank you!`,
                    )
                  : t(
                      `Paiement reçu. Commande ${order.number} confirmée.`,
                      `Payment received. Order ${order.number} confirmed.`,
                    )
              }
            >
              {paidOnArrival ? (
                <span className="block size-40" />
              ) : (
                <span
                  role="img"
                  aria-label={t('Confirmation du paiement en cours', 'Confirming your payment')}
                  className="motion-loop block size-40 animate-pulse rounded-full border-4 border-d-hairline"
                />
              )}
            </PaymentSuccess>
            {waiting && (
              <p role="status" className="mt-1 max-w-80 text-center text-d-ink-soft">
                {t(
                  'Nous confirmons votre paiement auprès de Stripe. Cela prend quelques secondes.',
                  'We’re confirming your payment with Stripe. This takes a few seconds.',
                )}
              </p>
            )}
          </div>
        )}

        {back === 'paid' && !paid && gaveUp && (
          <div role="status" className="mt-8 border border-d-hairline p-6 text-center">
            <p className="sf-serif text-2xl">
              {t('Toujours en attente de confirmation.', 'Still waiting for confirmation.')}
            </p>
            <p className="mt-2 text-d-ink-soft">
              {t(
                'Si vous avez payé, la commande sera confirmée sous peu. Gardez ce lien et actualisez la page.',
                'If you paid, the order will be confirmed shortly. Keep this link and refresh the page.',
              )}
            </p>
            <a href={`/c/${token}`} className="sf-btn sf-btn-ghost mt-5">
              <RefreshCcw size={16} /> {t('Actualiser', 'Refresh')}
            </a>
          </div>
        )}

        {!paid && !waiting && !(back === 'paid' && gaveUp) && (
          <div className="mt-8">
            {back === 'cancelled' && (
              <p role="status" className="mb-5 border border-d-hairline p-4">
                {t(
                  'Paiement annulé. Rien n’a été débité : vous pouvez réessayer.',
                  'Payment cancelled. You have not been charged: you can try again.',
                )}
              </p>
            )}
            {sessionExpired && (
              <p role="status" className="mb-5 border border-d-hairline p-4">
                {t(
                  'La page de paiement a expiré. Ouvrez-en une nouvelle pour payer.',
                  'The payment page expired. Open a new one to pay.',
                )}
              </p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                pay();
              }}
            >
              <label htmlFor="receipt-email" className="sf-eyebrow mb-1 block">
                {t('E-mail pour le reçu, facultatif', 'Email for your receipt, optional')}
              </label>
              <input
                id="receipt-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={!emailOk}
                placeholder="you@example.com"
                className="w-full border-b border-d-ink/30 bg-transparent py-2 text-base outline-none focus:border-[var(--sf-ink)]"
              />
              {!emailOk && (
                <p className="mt-1 text-[0.9375rem] text-d-alert">
                  {t('Cette adresse e-mail semble incorrecte.', 'This email address looks wrong.')}
                </p>
              )}
              <button
                type="submit"
                disabled={starting || !emailOk}
                className="sf-btn sf-btn-primary mt-6 w-full disabled:opacity-50"
              >
                {starting
                  ? t('Ouverture de Stripe…', 'Opening Stripe…')
                  : sessionExpired || back === 'cancelled'
                    ? t('Réessayer', 'Try again')
                    : t('Payer en toute sécurité avec Stripe', 'Pay securely with Stripe')}
              </button>
              <p className="mt-3 text-center text-[0.9375rem] text-d-ink-soft">
                {t(
                  'Carte bancaire et autres moyens de paiement proposés par Stripe.',
                  'Card and the other payment methods Stripe offers.',
                )}
              </p>
            </form>
          </div>
        )}

        {problem && (
          <p role="alert" className="mt-4 border border-d-alert/40 bg-d-alert/5 p-3 text-d-alert">
            {problem}
          </p>
        )}

        <Steps live={live} />
      </Panel>
    </>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  const t = useT();
  return (
    <section
      aria-label={t('Paiement', 'Payment')}
      className="sf-rise border border-d-hairline bg-d-paper p-6 sm:p-8"
    >
      {children}
    </section>
  );
}

/** Order received, paid, handed over: the order page that replaces status messages in a chat (design.md section 6). */
function Steps({ live }: { live: Live }) {
  const t = useT();
  const lang = useLang();
  const at = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'fr-FR', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(iso))
      : null;
  const steps = [
    { label: t('Commande reçue', 'Order received'), done: true, when: null },
    {
      label: t('Paiement reçu', 'Payment received'),
      done: live.status === 'paid' || live.status === 'fulfilled',
      when: at(live.paidAt),
    },
    {
      label: t('Remise ou livrée', 'Handed over or delivered'),
      done: live.status === 'fulfilled',
      when: at(live.fulfilledAt),
    },
  ];
  return (
    <ol className="mt-8 grid grid-cols-3 border-t border-d-hairline pt-5">
      {steps.map((s, i) => (
        <li key={s.label} className="relative pr-2">
          <span
            aria-hidden="true"
            className={`grid size-7 place-items-center border text-sm font-semibold transition-colors duration-[var(--dur-ui)] ${s.done ? 'border-[var(--sf-ink)] bg-[var(--sf-ink)] text-d-paper' : 'border-d-hairline text-d-ink-soft'}`}
          >
            {s.done ? <Check size={14} /> : i + 1}
          </span>
          <span
            className={`mt-2 block leading-tight ${s.done ? 'font-semibold' : 'text-d-ink-soft'}`}
          >
            {s.label}
            <span className="sr-only">
              {s.done ? t(' : fait', ': done') : t(' : à venir', ': to come')}
            </span>
          </span>
          {s.when && <span className="tnum block text-[0.9375rem] text-d-ink-soft">{s.when}</span>}
        </li>
      ))}
    </ol>
  );
}
