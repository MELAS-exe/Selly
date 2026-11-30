'use client';

// Payouts (design.md section 4): the vendor's Stripe Connect (Express) account. Customers pay through Stripe Checkout
// and Stripe pays the vendor out; Selly never holds the money. Core owns the account: this page shows its status
// (GET /vendors/me/payouts), sends the vendor to Stripe's onboarding (POST .../onboarding, which needs a recent
// password check) and to the Stripe dashboard (POST .../dashboard-link).

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { ApiError } from '@/lib/browser-api';
import type { PayoutsState } from '@/lib/vendor-types';
import { useT } from '../../lang';
import { errorText, useDashboard, useResource } from '../data';
import { fmtMoney, fmtWhen } from '../format';
import { ArrowDownLeft, ExternalLink, Landmark, TriangleAlert } from '../icons';
import type { Page, PayoutsStatus, VendorOrder } from '../types';
import { Badge, Empty, Failed, InfoRow, Loading, Modal, PageTitle, PanelHead } from '../ui';

/** "individual.verification.document" to "Individual › verification › document". */
export function requirementLabel(code: string): string {
  const words = code
    .replace(/_/g, ' ')
    .split('.')
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w));
  return words.join(' › ');
}

const TONE: Record<PayoutsState, 'paid' | 'pending' | 'alert' | 'muted'> = {
  active: 'paid',
  pending: 'pending',
  restricted: 'alert',
  not_started: 'muted',
};

export function Payouts() {
  const t = useT();
  const { request, flash } = useDashboard();
  const payouts = useResource<PayoutsStatus>('/vendors/me/payouts');
  const paid = useResource<Page<VendorOrder>>('/orders?status=paid');
  const shipped = useResource<Page<VendorOrder>>('/orders?status=fulfilled');
  const [busy, setBusy] = useState(false);
  const [askPassword, setAskPassword] = useState(false);

  const p = payouts.data;
  const label: Record<PayoutsState, string> = {
    not_started: t('Non configuré', 'Not set up'),
    pending: t('En cours de vérification', 'In review'),
    active: t('Actif', 'Active'),
    restricted: t('Action requise', 'Action required'),
  };
  const received = [...(paid.data?.data ?? []), ...(shipped.data?.data ?? [])]
    .filter((o) => o.paid_at)
    .sort((a, b) => (b.paid_at ?? '').localeCompare(a.paid_at ?? ''))
    .slice(0, 6);

  /** Goes to Stripe's onboarding. Core asks for a recent password check first: the modal collects it. */
  async function startOnboarding() {
    setBusy(true);
    try {
      const { url } = await request<{ url: string }>('/vendors/me/payouts/onboarding', {
        method: 'POST',
        body: {},
      });
      window.location.assign(url);
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'STEP_UP_REQUIRED') setAskPassword(true);
      else flash(errorText(err), 'error');
      setBusy(false);
    }
  }

  async function openStripe() {
    setBusy(true);
    try {
      const { url } = await request<{ url: string }>('/vendors/me/payouts/dashboard-link', {
        method: 'POST',
        body: {},
      });
      window.location.assign(url);
    } catch (err) {
      flash(errorText(err), 'error');
      setBusy(false);
    }
  }

  if (payouts.error && !p) return <Failed error={payouts.error} retry={payouts.reload} />;
  if (!p) return <Loading rows={4} />;

  const started = p.status !== 'not_started';
  return (
    <>
      <PageTitle
        eyebrow={t('Paiements · Stripe', 'Payments · Stripe')}
        title={t('Versements', 'Payouts')}
        description={t(
          'Vos clients paient par carte avec Stripe, et Stripe vous verse l’argent sur votre compte bancaire. Selly ne détient pas ces fonds.',
          'Your customers pay by card through Stripe, and Stripe pays you out to your bank account. Selly never holds these funds.',
        )}
        action={
          p.status === 'active' ? (
            <button type="button" className="button primary" disabled={busy} onClick={openStripe}>
              <ExternalLink size={14} />{' '}
              {t('Ouvrir le tableau de bord Stripe', 'Open Stripe dashboard')}
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={startOnboarding}
            >
              <Landmark size={14} />{' '}
              {started
                ? t('Reprendre la configuration', 'Continue setup')
                : t('Configurer les versements', 'Set up payouts')}
            </button>
          )
        }
      />
      {p.status === 'restricted' && (
        <div className="banner alert" role="alert">
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <TriangleAlert size={16} />
            {t(
              'Stripe a besoin d’informations supplémentaires. Tant que ce n’est pas réglé, les clients ne peuvent pas payer.',
              'Stripe needs more information. Until it is sorted out, customers cannot pay.',
            )}
          </span>
        </div>
      )}
      <div className="page-grid">
        <section className="panel payout-hero">
          <img className="stamp" src="/brand/selly-s-light.png" alt="" aria-hidden="true" />
          <div className="payout-tag">
            <Landmark size={15} /> {t('Compte Stripe', 'Stripe account')}
          </div>
          <div className="payout-amount" style={{ fontSize: 28 }}>
            {label[p.status]}
          </div>
          <div className="payout-alt">
            {p.status === 'active'
              ? t(
                  'Les paiements des clients sont versés sur votre compte bancaire.',
                  'Customer payments are paid out to your bank account.',
                )
              : t(
                  'Sans compte Stripe actif, la boutique ne peut pas encaisser.',
                  'Without an active Stripe account, the shop cannot take payments.',
                )}
          </div>
          {p.status !== 'active' && (
            <button
              type="button"
              className="button olive"
              disabled={busy}
              onClick={startOnboarding}
            >
              {started
                ? t('Reprendre la configuration', 'Continue setup')
                : t('Configurer avec Stripe', 'Set up with Stripe')}
            </button>
          )}
        </section>
        <section className="panel">
          <PanelHead
            title={t('Le compte', 'The account')}
            sub={t('Ce que Stripe a validé', 'What Stripe has verified')}
          />
          <div className="info-list">
            <InfoRow
              label={t('État', 'Status')}
              value={<Badge tone={TONE[p.status]}>{label[p.status]}</Badge>}
            />
            <InfoRow
              label={t('Paiements par carte', 'Card payments')}
              value={p.charges_enabled ? t('Activés', 'Enabled') : t('Pas encore', 'Not yet')}
            />
            <InfoRow
              label={t('Versements', 'Payouts')}
              value={p.payouts_enabled ? t('Activés', 'Enabled') : t('Pas encore', 'Not yet')}
            />
            <InfoRow
              label={t('Fonds détenus par Selly', 'Funds held by Selly')}
              value={t('Aucun', 'None')}
            />
          </div>
          {p.status === 'active' && (
            <div style={{ padding: '0 22px 22px' }}>
              <button type="button" className="button small" disabled={busy} onClick={openStripe}>
                <ExternalLink size={12} />{' '}
                {t('Ouvrir le tableau de bord Stripe', 'Open Stripe dashboard')}
              </button>
            </div>
          )}
        </section>
        {p.requirements_due.length > 0 && (
          <section className="panel">
            <PanelHead
              title={t('Informations demandées', 'Information requested')}
              sub={t('À fournir à Stripe pour continuer', 'To give Stripe to continue')}
            />
            <ul className="info-list" style={{ listStyle: 'none', margin: 0 }}>
              {p.requirements_due.map((r) => (
                <li className="info-row" key={r}>
                  <span>{requirementLabel(r)}</span>
                </li>
              ))}
            </ul>
            <div style={{ padding: '0 22px 22px' }}>
              <button
                type="button"
                className="button small primary"
                disabled={busy}
                onClick={startOnboarding}
              >
                {t('Compléter sur Stripe', 'Complete on Stripe')}
              </button>
            </div>
          </section>
        )}
        <section className="panel">
          <PanelHead
            title={t('Paiements reçus', 'Payments received')}
            sub={t('Les dernières commandes payées', 'The latest paid orders')}
          />
          {received.length === 0 ? (
            <Empty
              icon={ArrowDownLeft}
              title={t('Aucun paiement pour l’instant', 'No payments yet')}
              text={t('Les commandes payées s’afficheront ici.', 'Paid orders will show here.')}
            />
          ) : (
            <div className="info-list">
              {received.map((o) => (
                <InfoRow
                  key={o.id}
                  label={
                    <Link
                      href={`/app/orders/${o.id}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                    >
                      <ArrowDownLeft size={14} /> {o.number} · {o.customer.display_name}
                      <span className="table-secondary" style={{ margin: 0 }}>
                        {fmtWhen(o.paid_at as string)}
                      </span>
                    </Link>
                  }
                  value={`+ ${fmtMoney(o.total)}`}
                />
              ))}
            </div>
          )}
        </section>
        <section className="panel">
          <PanelHead
            title={t('Remboursements et litiges', 'Refunds and disputes')}
            sub={t('Ils se gèrent chez Stripe', 'They are handled in Stripe')}
          />
          <div
            style={{ padding: '18px 22px', fontSize: 13, lineHeight: 1.65, color: 'var(--ink-70)' }}
          >
            {t(
              'Pour rembourser un client ou répondre à un litige, utilisez le tableau de bord Stripe : Selly ne déclenche ni remboursement ni transfert.',
              'To refund a customer or answer a dispute, use the Stripe dashboard: Selly does not issue refunds or transfers.',
            )}
          </div>
        </section>
      </div>
      {askPassword && (
        <StepUpModal
          onClose={() => setAskPassword(false)}
          onDone={() => {
            setAskPassword(false);
            startOnboarding();
          }}
        />
      )}
    </>
  );
}

/** Asks for the password again (POST /auth/step-up): sensitive changes need a check from the last few minutes. */
export function StepUpModal({
  onClose,
  onDone,
  reason,
}: {
  onClose: () => void;
  onDone: () => void;
  /** Why the check is needed, in the page's two languages (default: payouts). */
  reason?: string;
}) {
  const t = useT();
  const { request } = useDashboard();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await request('/auth/step-up', { method: 'POST', body: { password } });
      onDone();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={t('Confirmez votre mot de passe', 'Confirm your password')} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="modal-copy">
          {reason ??
            t(
              'Pour configurer vos versements, confirmez d’abord que c’est bien vous.',
              'To set up payouts, first confirm it is you.',
            )}
        </p>
        <label className="form-label" htmlFor="stepup-password">
          {t('Mot de passe', 'Password')}
        </label>
        <input
          id="stepup-password"
          className="form-control"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error !== null}
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose}>
            {t('Annuler', 'Cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy || !password}>
            {busy ? t('Vérification…', 'Checking…') : t('Confirmer', 'Confirm')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
