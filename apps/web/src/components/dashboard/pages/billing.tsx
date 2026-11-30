'use client';

// Billing (design.md section 4): the plan is prepaid for 1, 3 or 12 months through Stripe Checkout and never renews
// on its own. "Pay" creates a Checkout Session and sends the vendor to it; Stripe returns to
// /app/billing?checkout=success|cancelled, and the page reads the state again until the payment shows.

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { PlansResponse } from '@/lib/vendor-types';
import { useT } from '../../lang';
import { newKey, useDashboard, useResource } from '../data';
import { daysUntil, fmtInt, fmtLongDate, fmtMoney } from '../format';
import { Zap } from '../icons';
import type { Page, PlanId, SubscriptionPayment, SubscriptionView } from '../types';
import { Badge, Failed, InfoRow, Loading, PageTitle, PanelHead, Progress } from '../ui';

const STATUS_TONE = {
  trialing: 'paid',
  active: 'paid',
  grace: 'pending',
  suspended: 'alert',
} as const;

/** After Stripe sends the vendor back, the webhook may be a few seconds behind: read again for up to 30 s. */
function useReturnFromCheckout(refresh: () => void) {
  const t = useT();
  const { flash } = useDashboard();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const result = params.get('checkout');
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (result === 'cancelled')
      flash(t('Paiement annulé. Rien n’a été débité.', 'Checkout cancelled. Nothing was charged.'));
    if (result === 'success') setConfirming(true);
    if (result) router.replace(pathname);
  }, [result, router, pathname, flash, t]);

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
  const { mutate, refresh } = useDashboard();
  const view = useResource<SubscriptionView>('/vendors/me/subscription');
  const plans = useResource<PlansResponse>('/plans');
  const history = useResource<Page<SubscriptionPayment>>('/vendors/me/subscription/payments');
  const confirming = useReturnFromCheckout(refresh);
  const [planId, setPlanId] = useState<PlanId | null>(null);
  const [months, setMonths] = useState<1 | 3 | 12>(1);
  const [busy, setBusy] = useState(false);

  if (view.error && !view.data) return <Failed error={view.error} retry={view.reload} />;
  if (!view.data || !plans.data) return <Loading rows={5} />;
  const v = view.data;
  const s = v.subscription;
  const chosen = planId ?? s?.plan_id ?? 'pro';
  const plan = plans.data.data.find((p) => p.id === chosen);
  const period = plan?.periods.find((p) => p.months === months);
  const end = s
    ? s.status === 'grace' && s.grace_ends_at
      ? s.grace_ends_at
      : s.current_period_end
    : null;
  const statusLabel: Record<string, string> = {
    trialing: t('Essai gratuit', 'Free trial'),
    active: t('Active', 'Active'),
    grace: t('Période de grâce', 'Grace period'),
    suspended: t('Suspendue', 'Suspended'),
  };
  const pending = (history.data?.data ?? []).find((p) => p.status === 'pending' && p.checkout_url);

  async function pay() {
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

  return (
    <>
      <PageTitle
        eyebrow={t('Votre compte · Selly', 'Your account · Selly')}
        title={t('Abonnement', 'Billing')}
        description={t(
          'Un abonnement prépayé, payé par carte avec Stripe. Pas de débit automatique, pas de commission Selly sur vos ventes.',
          'A prepaid plan, paid by card through Stripe. No automatic charge, and no Selly commission on your sales.',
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
            sub={t(
              'Votre formule se renouvelle quand vous le décidez',
              'Your plan renews when you decide',
            )}
          />
          <div className="info-list">
            <InfoRow
              label={t('État', 'Status')}
              value={s ? (statusLabel[s.status] ?? s.status) : t('Pas d’abonnement', 'No plan')}
            />
            {s && end && (
              <InfoRow
                label={
                  s.status === 'grace'
                    ? t('Fin de la grâce', 'Grace period ends')
                    : t('Fin de la période', 'Period ends')
                }
                value={`${fmtLongDate(end)} · ${Math.max(0, daysUntil(end))} ${t('j', 'd')}`}
              />
            )}
            {s?.next_plan_id && (
              <InfoRow
                label={t('Ensuite', 'Next')}
                value={plans.data.data.find((p) => p.id === s.next_plan_id)?.name ?? s.next_plan_id}
              />
            )}
            <InfoRow
              label={t('Paiement', 'Payment')}
              value={t('Carte, avec Stripe', 'Card, through Stripe')}
            />
          </div>
          <div className="draft-note" style={{ margin: '0 22px 22px' }}>
            {t(
              'Le renouvellement n’est jamais automatique. Choisissez une période et réglez-la quand vous voulez. Les jours restants sont conservés.',
              'Renewal is never automatic. Pick a period and pay whenever you like. Days you have left are kept.',
            )}
          </div>
          {pending?.checkout_url && (
            <div style={{ padding: '0 22px 22px' }}>
              <a className="button small" href={pending.checkout_url}>
                {t('Reprendre le paiement en cours', 'Resume the payment in progress')}
              </a>
            </div>
          )}
        </section>
        <section className="panel">
          <PanelHead
            title={t('Renouveler ou changer', 'Renew or change plan')}
            sub={t('Vous payez sur la page sécurisée de Stripe', 'You pay on Stripe’s secure page')}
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
                    onChange={() => setMonths(p.months)}
                    style={{ accentColor: '#173b32' }}
                  />{' '}
                  {p.months} {t('mois', p.months === 1 ? 'month' : 'months')}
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
              onClick={pay}
            >
              <Zap size={14} /> {t('Payer', 'Pay')} {period ? fmtMoney(period.price) : ''}
            </button>
          </div>
        </section>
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
            title={t('Paiements', 'Payments')}
            sub={t('Vos paiements d’abonnement', 'Your plan payments')}
          />
          <div className="info-list">
            {history.data?.data.map((p) => (
              <InfoRow
                key={p.id}
                label={`${plans.data?.data.find((x) => x.id === p.plan_id)?.name ?? p.plan_id} · ${p.months} ${t('mois', p.months === 1 ? 'month' : 'months')} · ${fmtLongDate(p.created_at)}`}
                value={
                  <>
                    {fmtMoney(p.amount)}{' '}
                    <Badge
                      tone={
                        p.status === 'paid' ? 'paid' : p.status === 'pending' ? 'pending' : 'muted'
                      }
                    >
                      {p.status === 'paid'
                        ? t('Payée', 'Paid')
                        : p.status === 'pending'
                          ? t('À payer', 'Unpaid')
                          : p.status === 'expired'
                            ? t('Expirée', 'Expired')
                            : t('Annulée', 'Cancelled')}
                    </Badge>
                  </>
                }
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
