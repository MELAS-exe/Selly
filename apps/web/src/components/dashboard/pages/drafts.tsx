'use client';

// Photo drafts (architecture.md 6.5 and 8.6): the vendor sends Selly a photo and a sentence, the vision model fills
// a draft, and nothing is published before the vendor checks it. Each field shows how sure the model is.

import { toDecimal, toMinor } from '@selly/money';
import { useEffect, useState } from 'react';
import { useT } from '../../lang';
import { useDashboard, useResource } from '../data';
import { fmtAgo, fmtMoney, formatOptions } from '../format';
import { Check, ImagePlus, TriangleAlert, X } from '../icons';
import type { Draft, Page } from '../types';
import { Badge } from '../ui';

/** Failed photo drafts the vendor has already been told about (localStorage, this device). */
const SEEN_FAILURES = 'selly-seen-draft-failures';
function readSeenFailures(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_FAILURES) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function rememberSeenFailures(ids: string[]) {
  try {
    const all = [...new Set([...readSeenFailures(), ...ids])].slice(-50);
    localStorage.setItem(SEEN_FAILURES, JSON.stringify(all));
  } catch {}
}

const FROM: Record<string, [string, string]> = {
  text: ['votre message', 'your message'],
  image: ['la photo', 'the photo'],
  price_tag: ['l’étiquette', 'the price tag'],
  inferred: ['une déduction', 'a guess'],
};

/**
 * Drafts still to check, at the top of the catalog. Drafts made with Selly are confirmed in the conversation;
 * these are the others (or ones left there), and failed photos of the last day. Nothing shows when all is checked.
 */
export function PendingDrafts() {
  const review = useResource<Page<Draft>>('/inventory/drafts?status=needs_review');
  const processing = useResource<Page<Draft>>('/inventory/drafts?status=processing', 4000);
  const failed = useResource<Page<Draft>>('/inventory/drafts?status=failed');
  // A failed photo is told once. The failures on screen are remembered as seen on this device right away (so the
  // alert is gone on the next visit), and the close button hides it now.
  const [seen, setSeen] = useState(readSeenFailures);
  const recentFailures = (failed.data?.data ?? []).filter(
    (d) => Date.now() - Date.parse(d.created_at) < 86_400_000 && !seen.includes(d.id),
  );
  const shownKey = recentFailures.map((d) => d.id).join(',');
  useEffect(() => {
    if (shownKey) rememberSeenFailures(shownKey.split(','));
  }, [shownKey]);
  const dismiss = () => setSeen(readSeenFailures());
  const toCheck = review.data?.data ?? [];
  const reading = processing.data?.data.length ?? 0;
  const t = useT();
  if (toCheck.length === 0 && reading === 0 && recentFailures.length === 0) return null;

  return (
    <section id="drafts" className="pending-drafts" aria-labelledby="drafts-title">
      <h2 id="drafts-title" className="panel-title">
        {t('Brouillons photo à vérifier', 'Photo drafts to check')}
      </h2>
      <p className="form-hint">
        {t(
          'Rien n’est publié avant votre confirmation. Pour en créer un, envoyez une photo à Selly.',
          'Nothing is published before you confirm. To make one, send Selly a photo.',
        )}
      </p>
      {reading > 0 && (
        <div className="draft-note" role="status">
          <b>{t('Lecture en cours…', 'Reading…')}</b>{' '}
          {t(
            `${reading} photo${reading > 1 ? 's' : ''} en cours d’analyse.`,
            `${reading} photo${reading > 1 ? 's' : ''} being read.`,
          )}
        </div>
      )}
      {recentFailures.length > 0 && (
        <div className="banner alert dismissable" role="status">
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <TriangleAlert size={16} />
            {t(
              `${recentFailures.length} photo${recentFailures.length > 1 ? 's' : ''} n’${recentFailures.length > 1 ? 'ont' : 'a'} pas pu être lue${recentFailures.length > 1 ? 's' : ''}. Reprenez la photo avec plus de lumière.`,
              `${recentFailures.length} photo${recentFailures.length > 1 ? 's' : ''} could not be read. Take the photo again with more light.`,
            )}
          </span>
          <button
            type="button"
            className="banner-close"
            aria-label={t('Fermer ce message', 'Close this message')}
            onClick={dismiss}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {toCheck.length > 0 && (
        <div className="draft-grid">
          {toCheck.map((d) => (
            <DraftCard key={d.id} draft={d} />
          ))}
        </div>
      )}
    </section>
  );
}

/** "12.50" in a currency to minor units, or null when it is not a positive amount that currency can hold. */
function parsePrice(input: string, currency: string): number | null {
  try {
    const minor = toMinor(input.trim().replace(',', '.'), currency);
    return minor > 0 ? minor : null;
  } catch {
    return null;
  }
}

function confidenceTone(c: number | undefined) {
  if (c === undefined) return 'muted' as const;
  return c >= 0.8 ? ('paid' as const) : c >= 0.6 ? ('pending' as const) : ('alert' as const);
}

function DraftCard({ draft: d }: { draft: Draft }) {
  const { mutate } = useDashboard();
  const t = useT();
  const x = d.extracted ?? {};
  const [title, setTitle] = useState(x.title?.value ?? '');
  const { vendor } = useDashboard();
  const currency = x.price?.value.currency ?? vendor?.currency ?? 'USD';
  const [price, setPrice] = useState(
    x.price?.value.amount ? toDecimal(x.price.value.amount, currency) : '',
  );
  const [category, setCategory] = useState(x.category?.value ?? '');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [target, setTarget] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const variants = x.variants ?? [];
  const open = d.questions.filter((q) => !answers[q.id]);
  const minor = parsePrice(price, currency);

  async function confirm() {
    setBusy(true);
    const edits: Record<string, unknown> = {};
    if (title !== (x.title?.value ?? '')) edits.title = title;
    if (category !== (x.category?.value ?? '')) edits.category = category || null;
    if (minor !== null && minor !== x.price?.value.amount)
      edits.price = { amount: minor, currency };
    try {
      await mutate(
        `/inventory/drafts/${d.id}/confirm`,
        {
          method: 'POST',
          body: {
            answers,
            edits,
            mode: target ? 'restock' : 'new',
            target_product_id: target || null,
          },
        },
        target
          ? t('Stock ajouté au produit existant.', 'Stock added to the existing product.')
          : t(`${title} ajouté au catalogue.`, `${title} added to the catalog.`),
      );
    } catch {
      setBusy(false);
    }
  }

  return (
    <article className="product-card">
      <div className="product-art draft-art">
        <ImagePlus size={28} strokeWidth={1.3} />
        <span className="art-label">
          {d.source === 'assistant' ? t('Via l’assistant', 'Via the assistant') : 'Photo'}
        </span>
        <Badge tone="pending">{t('À vérifier', 'To check')}</Badge>
      </div>
      <div className="product-info">
        <div className="table-secondary" style={{ marginTop: 0 }}>
          {fmtAgo(d.created_at)}
          {d.input_text ? t(` · « ${d.input_text} »`, ` · “${d.input_text}”`) : ''}
        </div>
        <Field label={t('Nom', 'Name')} from={x.title?.from} confidence={x.title?.confidence}>
          <input
            className="form-control"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <>
          <Field
            label={`${t('Prix', 'Price')} (${currency})`}
            from={x.price?.from}
            confidence={x.price?.confidence}
          >
            <input
              className="form-control"
              type="text"
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              aria-invalid={price.trim() !== '' && minor === null}
            />
          </Field>
          <Field
            label={t('Catégorie', 'Category')}
            from={x.category?.from}
            confidence={x.category?.confidence}
          >
            <input
              className="form-control"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </Field>
        </>
        {variants.length > 0 && (
          <p style={{ marginTop: 12 }}>
            {t('Variantes : ', 'Variants: ')}
            {variants.map((v) => formatOptions(v.options) || t('unique', 'single')).join(' · ')}
          </p>
        )}
        {d.questions.map((q) => (
          <div key={q.id} style={{ marginTop: 14 }}>
            <div className="form-label" style={{ margin: '0 0 8px' }}>
              {q.text}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {q.choices.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`button small ${answers[q.id] === c ? 'primary' : ''}`}
                  aria-pressed={answers[q.id] === c}
                  onClick={() => setAnswers((a) => ({ ...a, [q.id]: c }))}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        ))}
        {d.matches.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <label className="form-label" style={{ margin: '0 0 2px' }} htmlFor={`target-${d.id}`}>
              {t('Déjà au catalogue ?', 'Already in the catalog?')}
            </label>
            <select
              id={`target-${d.id}`}
              className="form-control"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">
                {t('Non, c’est un nouveau produit', 'No, it is a new product')}
              </option>
              {d.matches.map((m) => (
                <option key={m.product_id} value={m.product_id}>
                  {t(
                    `Ajouter le stock à « ${m.title} » (${Math.round(m.similarity * 100)} % ressemblant)`,
                    `Add the stock to “${m.title}” (${Math.round(m.similarity * 100)}% alike)`,
                  )}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="product-meta">
          <span>
            {minor !== null
              ? fmtMoney({ amount: minor, currency })
              : t('Prix à indiquer', 'Price to set')}
          </span>
        </div>
        <div className="draft-actions">
          <button
            type="button"
            className="button primary small"
            disabled={
              busy || open.length > 0 || title.trim().length < 2 || (!target && minor === null)
            }
            title={
              open.length
                ? t('Répondez d’abord aux questions', 'Answer the questions first')
                : undefined
            }
            onClick={confirm}
          >
            <Check size={13} />{' '}
            {target ? t('Ajouter le stock', 'Add the stock') : t('Publier', 'Publish')}
          </button>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() =>
              mutate(
                `/inventory/drafts/${d.id}/discard`,
                { method: 'POST', body: {} },
                t('Brouillon supprimé.', 'Draft deleted.'),
              ).catch(() => {})
            }
          >
            {t('Supprimer', 'Delete')}
          </button>
        </div>
      </div>
    </article>
  );
}

function Field({
  label,
  from,
  confidence,
  children,
}: {
  label: string;
  from?: string;
  confidence?: number;
  children: React.ReactNode;
}) {
  const t = useT();
  return (
    <div style={{ marginTop: 12 }}>
      <div className="form-label field-head" style={{ margin: 0 }}>
        <span>{label}</span>
        {confidence !== undefined && (
          <Badge tone={confidenceTone(confidence)}>
            {Math.round(confidence * 100)} %
            {from ? ` · ${FROM[from] ? t(...FROM[from]) : from}` : ''}
          </Badge>
        )}
      </div>
      {children}
    </div>
  );
}
