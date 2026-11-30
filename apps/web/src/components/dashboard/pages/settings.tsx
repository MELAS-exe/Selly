'use client';

// Settings: what PATCH /vendors/me and the category routes accept (docs/api.json). HANDOVER.md listed the branding
// and categories screens as missing; delivery zones, the assistant's tone and bargaining live here too.

import { currencyExponent, toMinor } from '@selly/money';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { storefrontStyle, usableBackground } from '@/lib/brand-colors';
import { ApiError } from '@/lib/browser-api';
import {
  DEFAULT_CTA,
  DEFAULT_TITLE,
  defaultEyebrow,
  defaultText,
  type HeroTexts,
  heroCopy,
} from '@/lib/hero';
import { toE164 } from '@/lib/onboarding';
import { useT } from '../../lang';
import { uploadImages, useDashboard } from '../data';
import { fmtMoney } from '../format';
import { ImagePlus, Plus, ShoppingBag, X } from '../icons';
import { PushToggle } from '../push';
import type { DeliveryZone, Vendor } from '../types';
import { InfoRow, Loading, PageTitle, PanelHead } from '../ui';

function Section({
  title,
  sub,
  onSubmit,
  busy,
  children,
}: {
  title: string;
  sub: string;
  onSubmit?: (e: FormEvent) => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <section className="panel">
      <PanelHead title={title} sub={sub} />
      <form
        style={{ padding: '4px 22px 22px' }}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit?.(e);
        }}
      >
        {children}
        {onSubmit && (
          <div className="modal-actions">
            <button type="submit" className="button primary small" disabled={busy}>
              {t('Enregistrer', 'Save')}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

const slugify = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'zone';

export function Settings() {
  const t = useT();
  const { vendor, mutate } = useDashboard();
  if (!vendor) return <Loading rows={6} />;
  return (
    <>
      <PageTitle
        eyebrow={t('Votre compte · boutique', 'Your account · shop')}
        title={t('Réglages', 'Settings')}
        description={t(
          'Ce que voient vos clients, et comment l’assistant leur répond.',
          'What your customers see, and how the assistant answers them.',
        )}
      />
      <div className="page-grid">
        <BrandingSection vendor={vendor} save={mutate} />
        <ShopSection vendor={vendor} save={mutate} />
        <DeliverySection vendor={vendor} save={mutate} />
        <AgentSection vendor={vendor} save={mutate} />
        <AlertsSection vendor={vendor} save={mutate} />
        <EmailSection vendor={vendor} save={mutate} />
      </div>
    </>
  );
}

type Save = ReturnType<typeof useDashboard>['mutate'];
const patch = (save: Save, body: unknown, done: string) =>
  save('/vendors/me', { method: 'PATCH', body }, done).catch(() => {});

const LOCALES: [string, string][] = [
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['fr-FR', 'Français'],
];

function ShopSection({ vendor, save }: { vendor: Vendor; save: Save }) {
  const t = useT();
  const [phone, setPhone] = useState(vendor.contact_phone_e164 ?? '');
  const [locale, setLocale] = useState(vendor.locale);
  const first = vendor.settings.hours?.[0];
  const defaultDays = t('lun-ven', 'Mon-Fri');
  const [days, setDays] = useState(first?.days ?? defaultDays);
  const [open, setOpen] = useState(first?.open ?? '09:00');
  const [close, setClose] = useState(first?.close ?? '19:00');
  const e164 = phone.trim() ? toE164(phone) : null;
  const bad = phone.trim() !== '' && !e164;
  return (
    <Section
      title={t('Boutique, contact et horaires', 'Shop, contact and hours')}
      sub={vendor.store_url.replace(/^https?:\/\//, '')}
      onSubmit={() =>
        !bad &&
        patch(
          save,
          {
            contact_phone_e164: e164,
            locale,
            settings: { hours: [{ days: days.trim() || defaultDays, open, close }] },
          },
          t('Réglages de la boutique enregistrés.', 'Shop settings saved.'),
        )
      }
    >
      <label className="form-label" htmlFor="s-lang">
        {t('Langue de la boutique et du tableau de bord', 'Language of the shop and the dashboard')}
      </label>
      <select
        id="s-lang"
        className="form-control"
        value={locale}
        onChange={(e) => setLocale(e.target.value)}
      >
        {LOCALES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
        {!LOCALES.some(([value]) => value === locale) && <option value={locale}>{locale}</option>}
      </select>
      <div className="info-list" style={{ padding: 0, marginTop: 14 }}>
        <InfoRow label={t('Devise', 'Currency')} value={vendor.currency} />
      </div>
      <p className="form-hint">
        {vendor.currency_locked
          ? t(
              'Les prix, les commandes et les ventes sont dans cette devise. Elle ne peut plus changer : la boutique a déjà des produits.',
              'Prices, orders and sales use this currency. It can no longer change: the shop already has products.',
            )
          : t(
              'Les prix, les commandes et les ventes sont dans cette devise. Choisissez-la avant d’ajouter votre premier produit.',
              'Prices, orders and sales use this currency. It is fixed once you add your first product.',
            )}
      </p>
      <label className="form-label" htmlFor="s-phone">
        {t(
          'Téléphone de contact, quand l’assistant passe la main',
          'Contact phone, for when the assistant hands over',
        )}
      </label>
      <input
        id="s-phone"
        className="form-control"
        type="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="+1 415 555 0123"
        autoComplete="tel"
        aria-invalid={bad}
      />
      {bad && (
        <p className="form-error">
          {t(
            'Numéro invalide. Écrivez-le avec l’indicatif du pays, par exemple +33 6 12 34 56 78.',
            'Invalid number. Include the country code, for example +1 415 555 0123.',
          )}
        </p>
      )}
      <div className="form-label" style={{ marginBottom: 0 }}>
        {t(
          'Horaires, que l’assistant donne aux clients',
          'Opening hours, which the assistant gives to customers',
        )}
      </div>
      <div className="hours-grid">
        <input
          className="form-control"
          aria-label={t('Jours', 'Days')}
          maxLength={30}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          placeholder={defaultDays}
        />
        <input
          className="form-control"
          aria-label={t('Ouverture', 'Opening')}
          type="time"
          value={open}
          onChange={(e) => setOpen(e.target.value)}
        />
        <input
          className="form-control"
          aria-label={t('Fermeture', 'Closing')}
          type="time"
          value={close}
          onChange={(e) => setClose(e.target.value)}
        />
      </div>
    </Section>
  );
}

/** A zone name as the assistant matches it: no accents, no case, single spaces. */
const zoneKey = (label: string) => slugify(label.replace(/\s+/g, ' ').trim());

/** "4.50" in the shop's currency as minor units; empty is free; null when it cannot be read. */
function parseFee(input: string, currency: string): number | null {
  if (!input.trim()) return 0;
  try {
    return toMinor(input.trim().replace(',', '.'), currency);
  } catch {
    return null;
  }
}

function DeliverySection({ vendor, save }: { vendor: Vendor; save: Save }) {
  const t = useT();
  const d = vendor.settings.delivery;
  const currency = vendor.currency;
  const [zones, setZones] = useState<DeliveryZone[]>(d?.zones ?? []);
  const [pickup, setPickup] = useState(d?.pickup.available ?? false);
  const [address, setAddress] = useState(d?.pickup.address_text ?? '');
  const [label, setLabel] = useState('');
  const [fee, setFee] = useState('');
  // Two zones with one name leave the assistant two prices for the same place: never add one, flag old ones.
  const count = new Map<string, number>();
  for (const z of zones) count.set(zoneKey(z.label), (count.get(zoneKey(z.label)) ?? 0) + 1);
  const doubled = [...count.values()].some((n) => n > 1);
  const taken = label.trim() !== '' && count.has(zoneKey(label));
  const minorFee = parseFee(fee, currency);
  return (
    <Section
      title={t('Livraison', 'Delivery')}
      sub={t(
        'Les frais que l’assistant ajoute au total',
        'The fees the assistant adds to the total',
      )}
      busy={doubled}
      onSubmit={() =>
        !doubled &&
        patch(
          save,
          {
            settings: {
              delivery: {
                zones,
                pickup: { available: pickup, address_text: address.trim() || null },
              },
            },
          },
          t('Livraison enregistrée.', 'Delivery saved.'),
        )
      }
    >
      {zones.length > 0 ? (
        <div className="zone-list" aria-label={t('Zones de livraison', 'Delivery zones')}>
          {zones.map((z) => {
            const twice = (count.get(zoneKey(z.label)) ?? 0) > 1;
            return (
              <div className={`zone-row${twice ? ' doubled' : ''}`} key={z.id}>
                <span>
                  {z.label}
                  {twice && <em>{t('en double', 'duplicate')}</em>}
                </span>
                <b>{z.fee.amount ? fmtMoney(z.fee) : t('Offerte', 'Free')}</b>
                <button
                  type="button"
                  className="button small ghost"
                  aria-label={t(`Retirer ${z.label}`, `Remove ${z.label}`)}
                  onClick={() => setZones((all) => all.filter((x) => x.id !== z.id))}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="form-hint">
          {t(
            'Aucune zone : ajoutez les zones où vous livrez.',
            'No zone yet: add the areas you deliver to.',
          )}
        </p>
      )}
      {doubled && (
        <p className="form-error">
          {t(
            'Une zone apparaît deux fois avec des frais différents. Retirez celle qui n’est plus bonne pour enregistrer.',
            'A zone appears twice with different fees. Remove the wrong one to save.',
          )}
        </p>
      )}
      <div className="zone-add">
        <div>
          <label className="form-label" htmlFor="z-label">
            {t('Zone', 'Zone')}
          </label>
          <input
            id="z-label"
            className="form-control"
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t('Ex. Centre-ville', 'E.g. Downtown')}
            aria-invalid={taken}
            aria-describedby={taken ? 'z-taken' : undefined}
          />
        </div>
        <div>
          <label className="form-label" htmlFor="z-fee">
            {t('Frais', 'Fee')} ({currency})
          </label>
          <input
            id="z-fee"
            className="form-control"
            type="text"
            inputMode="decimal"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            placeholder={currencyExponent(currency) === 0 ? '500' : '4.50'}
            aria-invalid={minorFee === null}
          />
        </div>
        <button
          type="button"
          className="button small"
          disabled={!label.trim() || taken || zones.length >= 20 || minorFee === null}
          onClick={() => {
            let id = slugify(label);
            while (zones.some((z) => z.id === id)) id = `${id}-2`.slice(0, 40);
            setZones((all) => [
              ...all,
              { id, label: label.trim(), fee: { amount: minorFee ?? 0, currency } },
            ]);
            setLabel('');
            setFee('');
          }}
        >
          <Plus size={12} /> {t('Ajouter', 'Add')}
        </button>
      </div>
      {minorFee === null && (
        <p className="form-error">
          {t(
            `Entrez un montant en ${currency}, sans symbole.`,
            `Enter an amount in ${currency}, without a symbol.`,
          )}
        </p>
      )}
      {taken && (
        <p className="form-error" id="z-taken">
          {t(
            'Cette zone existe déjà. Retirez-la d’abord pour changer ses frais.',
            'This zone already exists. Remove it first to change its fee.',
          )}
        </p>
      )}
      <label className="form-label" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={pickup}
          onChange={(e) => setPickup(e.target.checked)}
          style={{ accentColor: '#173b32' }}
        />
        {t('Retrait possible à la boutique', 'Pickup available at the shop')}
      </label>
      {pickup && (
        <input
          className="form-control"
          aria-label={t('Adresse de retrait', 'Pickup address')}
          maxLength={200}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder={t('12 rue du Marché', '12 Market Street')}
        />
      )}
    </Section>
  );
}

function AgentSection({ vendor, save }: { vendor: Vendor; save: Save }) {
  const t = useT();
  const a = vendor.settings.agent;
  const [enabled, setEnabled] = useState(a.enabled);
  const [tone, setTone] = useState(a.tone);
  const [mode, setMode] = useState(a.negotiation?.mode ?? 'fixed');
  const [max, setMax] = useState(String(a.negotiation?.max_discount_pct ?? 5));
  return (
    <Section
      title={t('Assistant', 'Assistant')}
      sub={t(
        'L’assistant répond aux clients sur votre boutique',
        'The assistant answers customers in your shop',
      )}
      onSubmit={() =>
        patch(
          save,
          {
            settings: {
              agent: {
                enabled,
                tone,
                negotiation: {
                  mode,
                  max_discount_pct: Math.min(30, Math.max(0, Number(max) || 0)),
                },
              },
            },
          },
          t('Assistant enregistré.', 'Assistant saved.'),
        )
      }
    >
      <label className="form-label" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          style={{ accentColor: '#173b32' }}
        />
        {t('Assistant actif', 'Assistant on')}
      </label>
      <label className="form-label" htmlFor="a-tone">
        {t('Ton', 'Tone')}
      </label>
      <select
        id="a-tone"
        className="form-control"
        value={tone}
        onChange={(e) => setTone(e.target.value as typeof tone)}
      >
        <option value="friendly">
          {t('Chaleureux (tutoiement possible)', 'Friendly and relaxed')}
        </option>
        <option value="formal">{t('Poli (vouvoiement)', 'Polite and formal')}</option>
      </select>
      <label className="form-label" htmlFor="a-neg">
        {t('Marchandage', 'Haggling')}
      </label>
      <select
        id="a-neg"
        className="form-control"
        value={mode}
        onChange={(e) => setMode(e.target.value as typeof mode)}
      >
        <option value="fixed">
          {t(
            'Prix fixes : l’assistant ne baisse pas',
            'Fixed prices: the assistant does not lower them',
          )}
        </option>
        <option value="allow">
          {t('Remise possible, jusqu’à une limite', 'Discount allowed, up to a limit')}
        </option>
      </select>
      {mode === 'allow' && (
        <>
          <label className="form-label" htmlFor="a-max">
            {t('Remise maximale (%)', 'Maximum discount (%)')}
          </label>
          <input
            id="a-max"
            className="form-control"
            type="number"
            min="0"
            max="30"
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
        </>
      )}
    </Section>
  );
}

/** Selly's paper: the shop's background when the vendor has not chosen one. */
const PAPER = '#f6f4f0';
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** A picture being chosen: the stored key and URL, or a new file shown from memory until it is saved. */
interface Picture {
  key: string | null;
  url: string | null;
  file: File | null;
}

function usePicture(key: string | null | undefined, url: string | null | undefined) {
  const [pic, setPic] = useState<Picture>({ key: key ?? null, url: url ?? null, file: null });
  // A local preview URL lives until the next pick or the page closes.
  useEffect(() => {
    const local = pic.file ? pic.url : null;
    return () => {
      if (local) URL.revokeObjectURL(local);
    };
  }, [pic]);
  return [pic, setPic] as const;
}

function PicturePicker({
  label,
  hint,
  pic,
  onPick,
  onError,
  wide,
}: {
  label: string;
  hint: string;
  pic: Picture;
  onPick: (p: Picture) => void;
  onError: (message: string) => void;
  wide?: boolean;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="picture-field">
      <div className="form-label">{label}</div>
      <div className={`picture-row${wide ? ' wide' : ''}`}>
        <span className="picture-thumb">
          {pic.url ? <img src={pic.url} alt="" /> : <ImagePlus size={18} />}
        </span>
        <span className="picture-actions">
          <input
            ref={input}
            type="file"
            accept={IMAGE_TYPES.join(',')}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              if (!IMAGE_TYPES.includes(f.type))
                return onError(
                  t('Choisissez une photo JPEG, PNG ou WebP.', 'Choose a JPEG, PNG or WebP photo.'),
                );
              if (f.size > MAX_IMAGE_BYTES)
                return onError(t('Cette photo dépasse 8 Mo.', 'This photo is over 8 MB.'));
              onPick({ key: null, url: URL.createObjectURL(f), file: f });
            }}
          />
          <button type="button" className="button small" onClick={() => input.current?.click()}>
            {pic.url ? t('Changer', 'Change') : t('Choisir une image', 'Choose an image')}
          </button>
          {pic.url && (
            <button
              type="button"
              className="button small ghost"
              onClick={() => onPick({ key: null, url: null, file: null })}
            >
              {t('Retirer', 'Remove')}
            </button>
          )}
        </span>
      </div>
      <p className="form-hint">{hint}</p>
    </div>
  );
}

/**
 * Name, logo, colours and banner, with the shop as it will look, updated while the vendor types. New pictures are
 * uploaded on save; core resizes them and strips their metadata before anything is stored.
 */
function BrandingSection({ vendor, save }: { vendor: Vendor; save: Save }) {
  const t = useT();
  const { request, flash, demo } = useDashboard();
  const b = vendor.settings.branding;
  const [name, setName] = useState(vendor.display_name);
  const [primary, setPrimary] = useState(b?.primary_color ?? '#173b32');
  const [accent, setAccent] = useState(b?.accent_color ?? '#8aae4a');
  const [background, setBackground] = useState(b?.background_color ?? PAPER);
  const darkBackground = !usableBackground(background);
  const [banner, setBanner] = useState(b?.banner?.text ?? '');
  const [href, setHref] = useState(b?.banner?.href ?? '');
  // The shop page's opening words; an empty field keeps the storefront's default (shown as the placeholder).
  const [hero, setHero] = useState<HeroTexts>({
    eyebrow: b?.hero?.eyebrow ?? '',
    title: b?.hero?.title ?? '',
    text: b?.hero?.text ?? '',
    cta: b?.hero?.cta ?? '',
  });
  const setLine = (k: keyof HeroTexts) => (v: string) => setHero((h) => ({ ...h, [k]: v }));
  const [logo, setLogo] = usePicture(b?.logo_key, b?.logo_url);
  const [cover, setCover] = usePicture(b?.banner?.image_key, b?.banner?.image_url);
  const [busy, setBusy] = useState(false);
  const nameOk = name.trim().length >= 2;
  const shopName = name.trim() || vendor.display_name;

  async function submit() {
    if (!nameOk) return;
    setBusy(true);
    try {
      const keyOf = async (p: Picture) =>
        p.file && !demo ? ((await uploadImages(request, [p.file]))[0] ?? null) : p.key;
      const [logoKey, coverKey] = [await keyOf(logo), await keyOf(cover)];
      const hasBanner = banner.trim() !== '' || coverKey !== null;
      await save(
        '/vendors/me',
        {
          method: 'PATCH',
          body: {
            display_name: name.trim(),
            settings: {
              branding: {
                logo_key: logoKey,
                primary_color: primary,
                accent_color: accent,
                // Selly's paper is stored as "none", so a later change of the default reaches the shop.
                background_color:
                  background.toLowerCase() === PAPER || darkBackground ? null : background,
                banner: hasBanner
                  ? { text: banner.trim(), href: href.trim() || null, image_key: coverKey }
                  : null,
                hero,
              },
            },
          },
        },
        t('Identité et apparence enregistrées.', 'Name and appearance saved.'),
      );
    } catch (err) {
      // mutate already shows core's refusals; an upload that failed before it says so here.
      if (!(err instanceof ApiError))
        flash(
          t('L’envoi de l’image a échoué. Réessayez.', 'The image failed to upload. Try again.'),
          'error',
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel identity-panel">
      <PanelHead
        title={t('Identité et apparence', 'Name and appearance')}
        sub={t(
          'Le nom, le logo, les couleurs et le bandeau que voient vos clients',
          'The name, logo, colors and banner your customers see',
        )}
      />
      <div className="identity-layout">
        <form
          className="identity-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="form-label" htmlFor="s-name">
            {t('Nom de la boutique', 'Shop name')}
          </label>
          <input
            id="s-name"
            className="form-control"
            minLength={2}
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!nameOk}
          />
          <PicturePicker
            label="Logo"
            hint={t(
              'Carré de préférence. Il s’affiche à côté du nom, en haut de la boutique.',
              'Square works best. It shows next to the name, at the top of the shop.',
            )}
            pic={logo}
            onPick={setLogo}
            onError={(m) => flash(m, 'error')}
          />
          <div className="color-grid">
            {(
              [
                [t('Couleur principale', 'Main color'), primary, setPrimary],
                [t('Couleur d’accent', 'Accent color'), accent, setAccent],
                [t('Fond de la boutique', 'Shop background'), background, setBackground],
              ] as const
            ).map(([label, value, set]) => (
              <label key={label} className="form-label" style={{ display: 'grid', gap: 8 }}>
                {label}
                <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <input
                    type="color"
                    value={value}
                    onChange={(e) => set(e.target.value)}
                    style={{
                      width: 40,
                      height: 32,
                      border: '1px solid var(--line)',
                      padding: 0,
                      background: 'none',
                    }}
                  />
                  <code style={{ fontSize: 12, letterSpacing: 0, textTransform: 'none' }}>
                    {value}
                  </code>
                </span>
              </label>
            ))}
          </div>
          {darkBackground ? (
            <p className="form-error">
              {t(
                'Ce fond est trop foncé : le texte de la boutique ne serait plus lisible. Choisissez une couleur plus claire, sinon la boutique garde son fond actuel.',
                'This background is too dark: the shop’s text would be hard to read. Choose a lighter color, or the shop keeps its current background.',
              )}
            </p>
          ) : (
            background.toLowerCase() !== PAPER && (
              <button type="button" className="text-link" onClick={() => setBackground(PAPER)}>
                {t('Revenir au fond d’origine', 'Back to the original background')}
              </button>
            )
          )}
          <label className="form-label" htmlFor="b-banner">
            {t('Message du bandeau, facultatif', 'Banner message, optional')}
          </label>
          <input
            id="b-banner"
            className="form-control"
            maxLength={140}
            value={banner}
            onChange={(e) => setBanner(e.target.value)}
            placeholder={t('Livraison offerte dès 50 €', 'Free delivery over $50')}
          />
          {banner.trim() && (
            <>
              <label className="form-label" htmlFor="b-href">
                {t('Lien du message, facultatif', 'Message link, optional')}
              </label>
              <input
                id="b-href"
                className="form-control"
                type="url"
                value={href}
                onChange={(e) => setHref(e.target.value)}
                placeholder="https://…"
              />
            </>
          )}
          <PicturePicker
            label={t('Image du bandeau, facultative', 'Banner image, optional')}
            hint={t(
              'Une image large (par exemple 1600 × 600) en haut de la page d’accueil de la boutique.',
              'A wide image (for example 1600 × 600) at the top of the shop’s home page.',
            )}
            pic={cover}
            onPick={setCover}
            onError={(m) => flash(m, 'error')}
            wide
          />
          <fieldset className="hero-fields">
            <legend className="form-label">{t('Accueil de la boutique', 'Shop home page')}</legend>
            <p className="form-hint">
              {t(
                'Les premiers mots que voient vos clients. Laissez une ligne vide pour garder le texte proposé.',
                'The first words your customers see. Leave a line empty to keep the suggested text.',
              )}
            </p>
            {(
              [
                ['eyebrow', t('Petit titre', 'Eyebrow'), 60, defaultEyebrow(shopName)],
                ['title', t('Titre', 'Title'), 90, DEFAULT_TITLE],
                ['text', t('Texte', 'Text'), 240, defaultText(shopName)],
                ['cta', t('Bouton', 'Button'), 30, DEFAULT_CTA],
              ] as const
            ).map(([k, label, max, placeholder]) => (
              <div key={k}>
                <label className="form-label" htmlFor={`h-${k}`}>
                  {label}
                </label>
                {k === 'text' ? (
                  <textarea
                    id={`h-${k}`}
                    className="form-control"
                    rows={2}
                    maxLength={max}
                    value={hero[k] ?? ''}
                    onChange={(e) => setLine(k)(e.target.value)}
                    placeholder={placeholder}
                  />
                ) : (
                  <input
                    id={`h-${k}`}
                    className="form-control"
                    maxLength={max}
                    value={hero[k] ?? ''}
                    onChange={(e) => setLine(k)(e.target.value)}
                    placeholder={placeholder}
                  />
                )}
                {k === 'title' && (
                  <p className="form-hint">
                    {t(
                      'Après la virgule, le titre s’écrit en italique, dans la couleur d’accent.',
                      'After the comma, the title is set in italics, in the accent color.',
                    )}
                  </p>
                )}
              </div>
            ))}
          </fieldset>
          <div className="modal-actions">
            <button type="submit" className="button primary small" disabled={busy || !nameOk}>
              {busy ? t('Enregistrement…', 'Saving…') : t('Enregistrer', 'Save')}
            </button>
          </div>
        </form>
        <ShopPreview
          name={shopName}
          hero={hero}
          logo={logo.url}
          primary={primary}
          accent={accent}
          background={background}
          banner={banner.trim()}
          cover={cover.url}
          url={vendor.store_url}
        />
      </div>
    </section>
  );
}

/** The top of the shop page in the colours being chosen (the same rules as the storefront: storefrontStyle). */
function ShopPreview({
  name,
  hero,
  logo,
  primary,
  accent,
  background,
  banner,
  cover,
  url,
}: {
  name: string;
  hero: HeroTexts;
  logo: string | null;
  primary: string;
  accent: string;
  background: string;
  banner: string;
  cover: string | null;
  url: string;
}) {
  const vars = storefrontStyle({
    logo_url: logo,
    primary_color: primary,
    accent_color: accent,
    background_color: background,
    banner: null,
  });
  const t = useT();
  const copy = heroCopy(name, hero);
  return (
    <aside className="shop-preview" aria-label={t('Aperçu de la boutique', 'Shop preview')}>
      <div className="shop-preview-frame" style={vars as CSSProperties}>
        <div className="sp-announce">
          <span className="sp-dot" aria-hidden="true" />
          {banner || t('Paiement sécurisé par carte', 'Secure card payment')}
        </div>
        <div className="sp-header">
          <span className="sp-mark">
            {logo ? <img src={logo} alt="" /> : <span>{name.slice(0, 1).toUpperCase()}</span>}
            <b>{name}</b>
          </span>
          <ShoppingBag size={16} />
        </div>
        {cover && <img className="sp-cover" src={cover} alt="" />}
        <div className="sp-hero">
          <p className="sp-eyebrow">{copy.eyebrow}</p>
          <p className="sp-title">
            {copy.title[0]} {copy.title[1] && <em>{copy.title[1]}</em>}
          </p>
          <p className="sp-text">{copy.text}</p>
          <span className="sp-button">{copy.cta}</span>
        </div>
      </div>
      <p className="form-hint">
        {t('Aperçu mis à jour pendant que vous modifiez.', 'The preview updates as you edit.')}{' '}
        <a href={url} target="_blank" rel="noopener noreferrer">
          {t('Ouvrir ma boutique', 'Open my shop')}
        </a>
      </p>
    </aside>
  );
}

function AlertsSection({ vendor, save }: { vendor: Vendor; save: Save }) {
  const t = useT();
  const [push, setPush] = useState(vendor.settings.alerts.web_push);
  return (
    <Section
      title={t('Alertes', 'Alerts')}
      sub={t(
        'Commandes payées, clients qui attendent, rappels d’abonnement',
        'Paid orders, customers waiting, plan reminders',
      )}
      onSubmit={() =>
        patch(
          save,
          { settings: { alerts: { web_push: push } } },
          t('Alertes enregistrées.', 'Alerts saved.'),
        )
      }
    >
      <label className="form-label" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={push}
          onChange={(e) => setPush(e.target.checked)}
          style={{ accentColor: '#173b32' }}
        />
        {t('Envoyer des notifications à mes appareils', 'Send notifications to my devices')}
      </label>
      <p className="form-hint">
        {t(
          'Le tableau de bord affiche toujours les alertes en direct, même notifications coupées.',
          'The dashboard always shows alerts live, even with notifications off.',
        )}
      </p>
      <div className="info-list" style={{ padding: 0, marginTop: 8 }}>
        <PushToggle />
      </div>
    </Section>
  );
}

/**
 * Alerts by email: the vendor gives an address, Selly sends a 6-digit code there, and alerts go to it once the code
 * comes back (core: POST /vendors/me/alerts/email, then /verify). Paid orders, waiting customers, renewals.
 */
function EmailSection({ vendor, save }: { vendor: Vendor; save: Save }) {
  const t = useT();
  const email = vendor.settings.alerts.email;
  const [address, setAddress] = useState(email?.pending_address ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const confirmed = email?.address ?? null;
  const pending = email?.pending_address ?? null;
  const run = async (task: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await task();
    } catch {
      // mutate shows core's explanation.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title={t('Alertes par e-mail', 'Email alerts')}
      sub={t('Les mêmes alertes, dans votre boîte mail', 'The same alerts, in your inbox')}
    >
      {confirmed && (
        <div className="info-list" style={{ padding: 0 }}>
          <div className="info-row">
            <span>{t('Adresse confirmée', 'Confirmed address')}</span>
            <b>{confirmed}</b>
          </div>
        </div>
      )}
      {confirmed && (
        <label className="form-label" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={email?.enabled ?? true}
            disabled={busy}
            onChange={(e) =>
              run(() =>
                save(
                  '/vendors/me',
                  {
                    method: 'PATCH',
                    body: { settings: { alerts: { email_enabled: e.target.checked } } },
                  },
                  e.target.checked
                    ? t('Alertes par e-mail activées.', 'Email alerts on.')
                    : t('Alertes par e-mail coupées.', 'Email alerts off.'),
                ),
              )
            }
            style={{ accentColor: '#173b32' }}
          />
          {t('Recevoir les alertes par e-mail', 'Receive alerts by email')}
        </label>
      )}

      {pending ? (
        <>
          <p className="form-hint">
            {t('Un code à 6 chiffres a été envoyé à ', 'A 6-digit code was sent to ')}
            <b>{pending}</b>
            {t('. Il expire dans 15 minutes.', '. It expires in 15 minutes.')}
          </p>
          <label className="form-label" htmlFor="em-code">
            {t('Code reçu', 'Code received')}
          </label>
          <div className="code-row">
            <input
              id="em-code"
              className="form-control"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              placeholder="123456"
            />
            <button
              type="button"
              className="button primary small"
              disabled={busy || code.length !== 6}
              onClick={() =>
                run(async () => {
                  await save(
                    '/vendors/me/alerts/email/verify',
                    { method: 'POST', body: { code } },
                    t(
                      'Adresse confirmée : vos alertes arrivent aussi par e-mail.',
                      'Address confirmed: your alerts now also arrive by email.',
                    ),
                  );
                  setCode('');
                })
              }
            >
              {t('Confirmer', 'Confirm')}
            </button>
            <button
              type="button"
              className="button small ghost"
              disabled={busy}
              onClick={() =>
                run(() =>
                  save(
                    '/vendors/me/alerts/email',
                    { method: 'POST', body: { address: pending } },
                    t('Nouveau code envoyé.', 'New code sent.'),
                  ),
                )
              }
            >
              {t('Renvoyer', 'Resend')}
            </button>
          </div>
        </>
      ) : (
        <>
          <label className="form-label" htmlFor="em-address">
            {confirmed
              ? t('Changer d’adresse', 'Change address')
              : t('Votre adresse e-mail', 'Your email address')}
          </label>
          <div className="zone-add" style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}>
            <input
              id="em-address"
              className="form-control"
              type="email"
              autoComplete="email"
              maxLength={254}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="you@example.com"
            />
            <button
              type="button"
              className="button small"
              disabled={busy || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address.trim())}
              onClick={() =>
                run(() =>
                  save(
                    '/vendors/me/alerts/email',
                    { method: 'POST', body: { address: address.trim() } },
                    t('Code envoyé : regardez votre boîte mail.', 'Code sent: check your inbox.'),
                  ),
                )
              }
            >
              {t('Recevoir un code', 'Send me a code')}
            </button>
          </div>
        </>
      )}
      {(confirmed || pending) && (
        <button
          type="button"
          className="text-link"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await save(
                '/vendors/me/alerts/email',
                { method: 'DELETE' },
                t('Adresse retirée.', 'Address removed.'),
              );
              setAddress('');
              setCode('');
            })
          }
        >
          {confirmed ? t('Retirer l’adresse', 'Remove the address') : t('Annuler', 'Cancel')}
        </button>
      )}
    </Section>
  );
}
