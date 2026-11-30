'use client';

// Billing (design.md section 4): the plan is a Stripe subscription. "Subscribe" creates a Stripe Checkout Session in
// subscription mode and sends the vendor to it; Stripe returns to /app/billing?paid=1 and the page reads the state
// again until the subscription shows. After that Stripe bills each period. Payment method, plan change, cancellation
// and invoices are in the Stripe Customer Portal ("Manage billing", which needs a recent password check).

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/browser-api';
import type { PlansResponse } from '@/lib/vendor-types';
import { useT } from '../../lang';
import { errorText, newKey, useDashboard, useResource } from '../data';
import { daysUntil, fmtInt, fmtLongDate, fmtMoney } from '../format';
import { ExternalLink, Zap } from '../icons';
import type { Page, PlanId, SubscriptionPayment, SubscriptionView } from '../types';
import { Badge, Failed, InfoRow, Loading, PageTitle, PanelHead, Progress } from '../ui';
import { StepUpModal } from './payouts';

const STATUS_TONE = {
  trialing: 'paid',
  active: 'paid',
  grace: 'pending',
  suspended: 'alert',
} as const;

/** After Stripe sends the vendor back, the webhook may be a few seconds behind: read again for up to 30 s. */
function useReturnFromCheckout(refresh: () => void) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const returned = params.get('paid');
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (returned) {
      setConfirming(true);
      router.replace(pathname);
    }
  }, [returned, router, pathname]);

  useEffect(() => {
    if (!confirming) return;
    let tries = 0;
    const id = window.setInterval(() => {
      refresh();
      tries += 1;
      if (tries >= 10) {
        window.clearInterval(id);
        setConfirming(false);
      }
    }, 3000);
    refresh();
    return () => window.clearInterval(id);
  }, [confirming, refresh]);

  return confirming;
}

export function Billing() {
  const t = useT();
  const { mutate, refresh, request, flash } = useDashboard();
  const view = useResource<SubscriptionView>('/vendors/me/subscription');
  const plans = useResource<PlansResponse>('/plans');
  const history = useResource<Page<SubscriptionPayment>>('/vendors/me/subscription/payments');
  const confirming = useReturnFromCheckout(() => {
    refresh();
    view.reload();
    history.reload();
  });
  const [planId, setPlanId] = useState<PlanId | null>(null);
  const [months, setMonths] = useState<1 | 3 | 12>(1);
  const [busy, setBusy] = useState(false);
  const [askPassword, setAskPassword] = useState(false);

  if (view.error && !view.data) return <Failed error={view.error} retry={view.reload} />;
  if (!view.data || !plans.data) return <Loading rows={5} />;
  const v = view.data;
  const s = v.subscription;
  const chosen = planId ?? s?.plan_id ?? 'pro';
  const plan = plans.data.data.find((p) => p.id === chosen);
  const period = plan?.periods.find((p) => p.months === months);
  const canSubscribe = v.actions.includes('subscribe');
  const canManage = v.actions.includes('manage');
  const statusLabel: Record<string, string> = {
    trialing: t('Essai gratuit', 'Free trial'),
    active: t('Active', 'Active'),
    grace: t('Paiement en échec', 'Payment failed'),
    suspended: t('Suspendue', 'Suspended'),
  };
  const planName = (id: string) => plans.data?.data.find((p) => p.id === id)?.name ?? id;

  async function subscribe() {
    setBusy(true);
    try {
      const created = await mutate<{ checkout_url: string }>('/vendors/me/subscription/checkout', {
        method: 'POST',
        body: { plan_id: chosen, months },
        idempotencyKey: newKey(),
      });
      window.location.assign(created.checkout_url);
    } catch {
      setBusy(false);
    }
  }

  /** Opens the Stripe Customer Portal. Core asks for a recent password check first: the modal collects it. */
  async function manage() {
    setBusy(true);
    try {
      const { url } = await request<{ url: string }>('/vendors/me/subscription/portal', {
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

  return (
    <>
      <PageTitle
        eyebrow={t('Votre compte · Selly', 'Your account · Selly')}
        title={t('Abonnement', 'Billing')}
        description={t(
          'Un abonnement Stripe : la carte est débitée à chaque période, avec une facture Stripe. Pas de commission Selly sur vos ventes.',
          'A Stripe subscription: your card is charged each period and Stripe sends an invoice. No Selly commission on your sales.',
        )}
      />
      {confirming && (
        <div className="banner" role="status">
          <span>
            {t(
              'Paiement reçu par Stripe : nous mettons votre abonnement à jour…',
              'Payment received by Stripe: updating your plan…',
            )}
          </span>
        </div>
      )}
      {s?.status === 'grace' && (
        <div className="banner" role="alert">
          <span>
            {t(
              'Le dernier paiement a échoué. Stripe réessaie : mettez votre carte à jour avant la fin de la grâce pour garder votre boutique en ligne.',
              'The last payment failed. Stripe will retry: update your card before the grace period ends to keep your shop online.',
            )}
          </span>
          {canManage && (
            <button type="button" className="button small" disabled={busy} onClick={manage}>
              {t('Mettre à jour la carte', 'Update card')}
            </button>
          )}
        </div>
      )}
      <div className="page-grid">
        <section className="panel plan-card">
          <div className="eyebrow">{t('Formule actuelle', 'Current plan')}</div>
          <h2>{v.plan?.name ?? t('Aucune', 'None')}</h2>
          {s && (
            <Badge tone={STATUS_TONE[s.status] ?? 'pending'}>
              {statusLabel[s.status] ?? s.status}
            </Badge>
          )}
          {v.plan && (
            <div className="plan-price">
              <strong>{fmtMoney(v.plan.monthly_price)}</strong>
              <span>/ {t('mois', 'month')}</span>
            </div>
          )}
          <div className="usage-row">
            <div className="usage-top">
              <span>{t('Réponses de l’assistant ce mois', 'Assistant replies this month')}</span>
              <b>
                {fmtInt(v.usage.agent_turns.used)} / {fmtInt(v.usage.agent_turns.limit)}
              </b>
            </div>
            <Progress used={v.usage.agent_turns.used} limit={v.usage.agent_turns.limit} />
          </div>
          <div className="usage-row">
            <div className="usage-top">
              <span>{t('Brouillons photo ce mois', 'Photo drafts this month')}</span>
              <b>
                {fmtInt(v.usage.drafts.used)} / {fmtInt(v.usage.drafts.limit)}
              </b>
            </div>
            <Progress used={v.usage.drafts.used} limit={v.usage.drafts.limit} />
          </div>
          <div className="usage-row">
            <div className="usage-top">
              <span>{t('Produits au catalogue', 'Products in the catalog')}</span>
              <b>
                {fmtInt(v.usage.products.used)} / {fmtInt(v.usage.products.limit)}
              </b>
            </div>
            <Progress used={v.usage.products.used} limit={v.usage.products.limit} />
          </div>
          {v.actions.includes('start_trial') && (
            <button
              type="button"
              className="button primary"
              style={{ marginTop: 24 }}
              onClick={() =>
                mutate(
                  '/vendors/me/subscription/trial',
                  { method: 'POST', body: { plan_id: plans.data?.trial.plan_id ?? 'pro' } },
                  t(
                    'Essai démarré : votre boutique est en ligne.',
                    'Trial started: your shop is online.',
                  ),
                ).catch(() => {})
              }
            >
              <Zap size={14} />{' '}
              {t(
                `Démarrer l’essai de ${plans.data.trial.days} jours`,
                `Start the ${plans.data.trial.days}-day trial`,
              )}
            </button>
          )}
        </section>
        <section className="panel">
          <PanelHead
            title={t('Échéance', 'Renewal')}
            sub={
              s?.managed
                ? t('Stripe renouvelle votre formule', 'Stripe renews your plan')
                : t('Choisissez une formule pour continuer', 'Pick a plan to continue')
            }
          />
          <div className="info-list">
            <InfoRow
              label={t('État', 'Status')}
              value={s ? (statusLabel[s.status] ?? s.status) : t('Pas d’abonnement', 'No plan')}
            />
            {s?.billing_months && (
              <InfoRow
                label={t('Facturation', 'Billing')}
                value={t(
                  `Tous les ${s.billing_months} mois`,
                  s.billing_months === 1 ? 'Every month' : `Every ${s.billing_months} months`,
                )}
              />
            )}
            {s && (
              <InfoRow
                label={
                  s.status === 'grace' && s.grace_ends_at
                    ? t('Fin de la grâce', 'Grace period ends')
                    : s.cancel_at_period_end
                      ? t('Se termine le', 'Ends on')
                      : s.managed && s.status === 'active'
                        ? t('Prochain renouvellement', 'Renews on')
                        : s.trial
                          ? t('Fin de l’essai', 'Trial ends')
                          : t('Fin de la période', 'Period ends')
                }
                value={`${fmtLongDate(
                  s.status === 'grace' && s.grace_ends_at ? s.grace_ends_at : s.current_period_end,
                )} · ${Math.max(
                  0,
                  daysUntil(
                    s.status === 'grace' && s.grace_ends_at
                      ? s.grace_ends_at
                      : s.current_period_end,
                  ),
                )} ${t('j', 'd')}`}
              />
            )}
            <InfoRow
              label={t('Paiement', 'Payment')}
              value={t('Carte, avec Stripe', 'Card, through Stripe')}
            />
          </div>
          {s?.cancel_at_period_end && (
            <div className="draft-note" style={{ margin: '0 22px 22px' }}>
              {t(
                `Votre abonnement s’arrête le ${fmtLongDate(s.current_period_end)}. Vous pouvez le reprendre depuis « Gérer la facturation ».`,
                `Your plan cancels on ${fmtLongDate(s.current_period_end)}. You can resume it from “Manage billing”.`,
              )}
            </div>
          )}
          {canManage && (
            <div style={{ padding: '0 22px 22px' }}>
              <button
                type="button"
                className="button primary"
                style={{ width: '100%' }}
                disabled={busy}
                onClick={manage}
              >
                <ExternalLink size={14} /> {t('Gérer la facturation', 'Manage billing')}
              </button>
              <p style={{ margin: '10px 0 0', fontSize: 13, opacity: 0.75 }}>
                {t(
                  'Sur Stripe : changer de formule, mettre à jour la carte, annuler, télécharger les factures.',
                  'On Stripe: change plan, update your card, cancel, download invoices.',
                )}
              </p>
            </div>
          )}
        </section>
        {canSubscribe && (
          <section className="panel">
            <PanelHead
              title={t('Choisir une formule', 'Choose a plan')}
              sub={t(
                'Vous payez sur la page sécurisée de Stripe',
                'You pay on Stripe’s secure page',
              )}
            />
            <div className="info-list">
              <div className="info-row">
                <span>{t('Formule', 'Plan')}</span>
                <select
                  className="select"
                  aria-label={t('Formule', 'Plan')}
                  value={chosen}
                  onChange={(e) => setPlanId(e.target.value as PlanId)}
                >
                  {plans.data.data.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {fmtMoney(p.monthly_price)} / {t('mois', 'month')}
                    </option>
                  ))}
                </select>
              </div>
              {plan?.periods.map((p) => (
                <label className="info-row" key={p.months} style={{ cursor: 'pointer' }}>
                  <span>
                    <input
                      type="radio"
                      name="months"
                      checked={months === p.months}
                      onChange={() => setMonths(p.months as 1 | 3 | 12)}
                      style={{ accentColor: '#173b32' }}
                    />{' '}
                    {t(
                      `Tous les ${p.months} mois`,
                      p.months === 1 ? 'Every month' : `Every ${p.months} months`,
                    )}
                    {p.discount_pct > 0 && <Badge tone="paid">−{p.discount_pct} %</Badge>}
                  </span>
                  <b>{fmtMoney(p.price)}</b>
                </label>
              ))}
            </div>
            <div style={{ padding: '0 22px 22px' }}>
              <button
                type="button"
                className="button primary"
                style={{ width: '100%' }}
                disabled={busy || !period}
                onClick={subscribe}
              >
                <Zap size={14} /> {t('S’abonner', 'Subscribe')}{' '}
                {period ? `· ${fmtMoney(period.price)}` : ''}
              </button>
              <p style={{ margin: '10px 0 0', fontSize: 13, opacity: 0.75 }}>
                {t(
                  'Renouvelé automatiquement à chaque période. Vous pouvez annuler à tout moment.',
                  'Renews automatically each period. Cancel any time.',
                )}
              </p>
            </div>
          </section>
        )}
        <section className="panel">
          <PanelHead
            title={t('Ce qui est inclus', 'What is included')}
            sub={plan ? t(`Formule ${plan.name}`, `${plan.name} plan`) : ''}
          />
          {plan && (
            <div className="info-list">
              <InfoRow
                label={t('Boutique en ligne et commandes', 'Online shop and orders')}
                value={t('Illimitées', 'Unlimited')}
              />
              <InfoRow label={t('Produits', 'Products')} value={fmtInt(plan.limits.products)} />
              <InfoRow
                label={t('Réponses de l’assistant', 'Assistant replies')}
                value={`${fmtInt(plan.limits.agent_turns_per_month)} / ${t('mois', 'month')}`}
              />
              <InfoRow
                label={t('Brouillons photo', 'Photo drafts')}
                value={`${fmtInt(plan.limits.drafts_per_month)} / ${t('mois', 'month')}`}
              />
              <InfoRow
                label={t('Messages vocaux compris', 'Voice notes understood')}
                value={plan.limits.voice_notes ? t('Oui', 'Yes') : t('Non', 'No')}
              />
              <InfoRow
                label={t('Alertes par e-mail', 'Email alerts')}
                value={plan.limits.email_alerts ? t('Oui', 'Yes') : t('Non', 'No')}
              />
              <InfoRow
                label={t('Commission Selly par vente', 'Selly commission per sale')}
                value={t('Aucune', 'None')}
              />
            </div>
          )}
        </section>
      </div>
      {(history.data?.data.length ?? 0) > 0 && (
        <section className="panel" style={{ marginTop: 24 }}>
          <PanelHead
            title={t('Factures', 'Invoices')}
            sub={t('Vos factures d’abonnement Stripe', 'Your Stripe plan invoices')}
          />
          <div className="info-list">
            {history.data?.data.map((p) => (
              <InfoRow
                key={p.id}
                label={`${planName(p.plan_id)} · ${t(
                  `${p.months} mois`,
                  `${p.months} ${p.months === 1 ? 'month' : 'months'}`,
                )} · ${fmtLongDate(p.created_at)}`}
                value={
                  <>
                    {fmtMoney(p.amount)}{' '}
                    <Badge tone={p.status === 'paid' ? 'paid' : 'alert'}>
                      {p.status === 'paid' ? t('Payée', 'Paid') : t('Échec', 'Failed')}
                    </Badge>
                    {p.invoice_url && (
                      <>
                        {' '}
                        <a href={p.invoice_url} target="_blank" rel="noopener noreferrer">
                          {t('Voir la facture', 'View invoice')}
                        </a>
                      </>
                    )}
                    {p.invoice_pdf && (
                      <>
                        {' · '}
                        <a href={p.invoice_pdf} target="_blank" rel="noopener noreferrer">
                          PDF
                        </a>
                      </>
                    )}
                  </>
                }
              />
            ))}
          </div>
        </section>
      )}
      {askPassword && (
        <StepUpModal
          reason={t(
            'Pour gérer votre facturation, confirmez d’abord que c’est bien vous.',
            'To manage your billing, first confirm it is you.',
          )}
          onClose={() => setAskPassword(false)}
          onDone={() => {
            setAskPassword(false);
            manage();
          }}
        />
      )}
    </>
  );
}
