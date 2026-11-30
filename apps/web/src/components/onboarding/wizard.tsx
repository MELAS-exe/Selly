'use client';

// The first-run wizard: the shop (name, address, currency, phone, language), a first product, then Stripe payouts.
// Payouts come last because they leave for Stripe's own pages; every step after the shop can be skipped.

import { currencyExponent, toMinor } from '@selly/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useBrowserLang } from '@/components/auth/auth-form';
import { ApiError, api } from '@/lib/browser-api';
import { type Lang, translator } from '@/lib/i18n';
import {
  describeError,
  guessCurrency,
  guessLocale,
  type OnboardingStep,
  SLUG_PATTERN,
  SUPPORTED_CURRENCIES,
  slugify,
  stepFor,
  toE164,
} from '@/lib/onboarding';
import type { Vendor, VendorCreateRequest } from '@/lib/vendor-types';

type Screen = OnboardingStep | 'loading' | 'failed';

const inputClass =
  'peer w-full bg-transparent border-b border-[#11111130] py-2 px-0 pv-sans text-sm tracking-wider text-[#111] focus:outline-none focus:border-[#173B32] transition-colors rounded-none min-h-11';
const labelClass = 'block pv-sans text-[10px] uppercase tracking-widest text-black/50 mb-1';
const hintClass = 'pv-sans text-xs text-black/50 mt-1';
const primaryButton =
  'relative overflow-hidden pv-sans text-xs uppercase tracking-[0.2em] font-medium border border-[#173B32] bg-[#173B32] text-[#F6F4F0] py-4 px-8 w-full text-center min-h-12 hover:bg-transparent hover:text-[#173B32] transition-colors disabled:opacity-40 disabled:pointer-events-none cursor-pointer';
const linkButton = 'pv-sans text-xs underline underline-offset-4 min-h-11 cursor-pointer';

/** A short sentence about the next step, with a hairline in front (as in the landing page's lists). */
function Bullet({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="w-4 h-px bg-[#E3342F] mt-[0.7em] shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

export function Wizard() {
  const router = useRouter();
  const lang = useBrowserLang();
  const t = translator(lang);
  // load() runs once; the language it reports errors in is whatever the browser says by then.
  const langRef = useRef(lang);
  langRef.current = lang;
  const [screen, setScreen] = useState<Screen>('loading');
  const [vendor, setVendor] = useState<Vendor | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const steps: { id: Exclude<OnboardingStep, 'done'>; label: string }[] = [
    { id: 'shop', label: t('Votre boutique', 'Your shop') },
    { id: 'product', label: t('Un produit', 'A product') },
    { id: 'payouts', label: t('Versements', 'Payouts') },
  ];

  /** Reads where the vendor stands and shows the first step still missing. */
  const load = useCallback(async () => {
    try {
      const me = await api<Vendor>('/vendors/me');
      // Trial over or plan suspended: the dashboard stays open to renew.
      if (me.live_blockers.includes('subscription_suspended')) {
        router.replace('/app/billing');
        return;
      }
      setVendor(me);
      setScreen(stepFor(me));
    } catch (err) {
      if (err instanceof ApiError && err.problem.status === 401) {
        router.replace('/app/login?next=/app/onboarding');
      } else if (err instanceof ApiError && err.problem.status === 404) {
        setScreen('shop'); // signed in, no shop yet
      } else {
        setError(describeError(err, langRef.current));
        setScreen('failed');
      }
    }
  }, [router]);

  useEffect(() => {
    load();
  }, [load]);

  /** Runs one step's request, then moves on. */
  async function submit(task: () => Promise<unknown>, then: Screen) {
    setBusy(true);
    setError(null);
    try {
      await task();
      setScreen(then);
    } catch (err) {
      setError(describeError(err, lang));
    } finally {
      setBusy(false);
    }
  }

  const current = steps.findIndex((s) => s.id === screen);

  if (screen === 'loading') {
    return (
      <p role="status" className="pv-sans text-sm text-black/60 py-24">
        {t('Chargement…', 'Loading…')}
      </p>
    );
  }

  if (screen === 'failed') {
    return (
      <div className="py-12 max-w-md">
        <p role="alert" className="pv-sans text-sm border border-[#1111111f] p-6 mb-6">
          {error}
        </p>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setScreen('loading');
            load();
          }}
          className={primaryButton}
        >
          {t('Réessayer', 'Try again')}
        </button>
      </div>
    );
  }

  return (
    <div>
      {screen !== 'done' && (
        <ol
          aria-label={t('Progression', 'Progress')}
          className="flex gap-6 md:gap-10 mb-12 pb-6 border-b border-[#1111111f]"
        >
          {steps.map((s, i) => (
            <li
              key={s.id}
              aria-current={i === current ? 'step' : undefined}
              className={`pv-sans text-[10px] uppercase tracking-[0.2em] flex items-center gap-3 ${
                i === current ? 'text-[#173B32] font-medium' : 'text-black/40'
              }`}
            >
              <span
                className={`size-6 grid place-items-center rounded-full border tnum ${
                  i === current ? 'bg-[#173B32] text-[#F6F4F0] border-[#173B32]' : 'border-current'
                }`}
              >
                {i + 1}
              </span>
              <span className="hidden sm:inline">{s.label}</span>
            </li>
          ))}
        </ol>
      )}

      <div aria-live="assertive" role="alert" className="min-h-6">
        {error && (
          <p className="pv-sans text-sm text-[#a3214f] border border-[#a3214f]/30 px-4 py-3 mb-6">
            {error}
          </p>
        )}
      </div>

      {screen === 'shop' && (
        <ShopStep
          busy={busy}
          lang={lang}
          onSubmit={(body, locale) =>
            submit(async () => {
              await api<Vendor>('/vendors', { method: 'POST', body });
              if (locale !== 'en-US')
                await api('/vendors/me', { method: 'PATCH', body: { locale } });
              setVendor(await api<Vendor>('/vendors/me'));
            }, 'product')
          }
        />
      )}
      {screen === 'product' && vendor && (
        <ProductStep
          busy={busy}
          lang={lang}
          currency={vendor.currency}
          onSubmit={(body) =>
            submit(
              () =>
                api('/inventory', {
                  method: 'POST',
                  body,
                  idempotencyKey: crypto.randomUUID(),
                }),
              'payouts',
            )
          }
          onSkip={() => {
            setError(null);
            setScreen('payouts');
          }}
        />
      )}
      {screen === 'payouts' && (
        <PayoutsStep
          lang={lang}
          onSkip={() => {
            setError(null);
            setScreen('done');
          }}
        />
      )}
      {screen === 'done' && vendor && <DoneStep vendor={vendor} lang={lang} />}
    </div>
  );
}

/** "USD · US Dollar" in the browser's language. */
function currencyLabel(code: string, lang: Lang): string {
  try {
    const name = new Intl.DisplayNames([lang], { type: 'currency' }).of(code);
    return name ? `${code} · ${name}` : code;
  } catch {
    return code;
  }
}

function ShopStep({
  busy,
  lang,
  onSubmit,
}: {
  busy: boolean;
  lang: Lang;
  onSubmit: (body: VendorCreateRequest, locale: string) => void;
}) {
  const t = translator(lang);
  const ids = { name: useId(), slug: useId(), currency: useId(), phone: useId(), locale: useId() };
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [phone, setPhone] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [locale, setLocale] = useState('en-US');
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    setOrigin(window.location.origin);
    // Guesses from the browser, which the vendor can change.
    setCurrency(guessCurrency(navigator.language));
    setLocale(guessLocale(navigator.language));
  }, []);

  const nameOk = name.trim().length >= 2 && name.trim().length <= 60;
  const slugOk = SLUG_PATTERN.test(slug);
  const e164 = toE164(phone);
  const phoneOk = phone.trim() === '' || e164 !== null;
  const ready = nameOk && slugOk && phoneOk;

  return (
    <form
      className="flex flex-col gap-10 max-w-lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        onSubmit(
          {
            display_name: name.trim(),
            slug,
            currency,
            ...(e164 ? { contact_phone_e164: e164 } : {}),
          },
          locale,
        );
      }}
    >
      <div>
        <h1 className="pv-serif text-4xl md:text-5xl font-light mb-3">
          {t('Nommez votre boutique', 'Name your shop')}
        </h1>
        <p className="pv-sans text-sm text-black/60 leading-relaxed">
          {t(
            'C’est ce que vos clients voient en haut de votre boutique. Vous pourrez le changer plus tard.',
            'This is what customers see at the top of your shop. You can change it later.',
          )}
        </p>
      </div>

      <div>
        <label htmlFor={ids.name} className={labelClass}>
          {t('Nom de la boutique', 'Shop name')}
        </label>
        <input
          id={ids.name}
          value={name}
          maxLength={60}
          autoComplete="organization"
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(slugify(e.target.value));
          }}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor={ids.slug} className={labelClass}>
          {t('Adresse de la boutique', 'Shop address')}
        </label>
        <div className="flex items-baseline gap-1 border-b border-[#11111130] focus-within:border-[#173B32] transition-colors">
          <span className="pv-sans text-sm text-black/40 shrink-0">
            {origin.replace(/^https?:\/\//, '')}/s/
          </span>
          <input
            id={ids.slug}
            value={slug}
            maxLength={40}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(e.target.value.toLowerCase());
            }}
            aria-describedby={`${ids.slug}-hint`}
            aria-invalid={slug.length > 0 && !slugOk}
            className="flex-1 min-w-0 bg-transparent py-2 pv-sans text-sm tracking-wider text-[#111] focus:outline-none min-h-11"
          />
        </div>
        <p
          id={`${ids.slug}-hint`}
          className={`${hintClass} ${slug.length > 0 && !slugOk ? 'text-[#a3214f]' : ''}`}
        >
          {t(
            'Lettres, chiffres et tirets, de 3 à 40 caractères.',
            'Letters, numbers and dashes, 3 to 40 characters.',
          )}
        </p>
      </div>

      <div>
        <label htmlFor={ids.currency} className={labelClass}>
          {t('Devise', 'Currency')}
        </label>
        <select
          id={ids.currency}
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          aria-describedby={`${ids.currency}-hint`}
          className={inputClass}
        >
          {SUPPORTED_CURRENCIES.map((code) => (
            <option key={code} value={code}>
              {currencyLabel(code, lang)}
            </option>
          ))}
        </select>
        <p id={`${ids.currency}-hint`} className={hintClass}>
          {t(
            'Vos prix et vos ventes seront dans cette devise. Elle ne pourra plus changer une fois le premier produit ajouté.',
            'Your prices and sales use this currency. It cannot change once you add your first product.',
          )}
        </p>
      </div>

      <div>
        <label htmlFor={ids.locale} className={labelClass}>
          {t('Langue', 'Language')}
        </label>
        <select
          id={ids.locale}
          value={locale}
          onChange={(e) => setLocale(e.target.value)}
          className={inputClass}
        >
          <option value="en-US">English</option>
          <option value="fr-FR">Français</option>
        </select>
        <p className={hintClass}>
          {t(
            'La langue de votre boutique et de votre tableau de bord.',
            'The language of your shop and your dashboard.',
          )}
        </p>
      </div>

      <div>
        <label htmlFor={ids.phone} className={labelClass}>
          {t('Téléphone de contact', 'Contact phone')}{' '}
          <span className="normal-case tracking-normal">({t('facultatif', 'optional')})</span>
        </label>
        <input
          id={ids.phone}
          type="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          aria-invalid={!phoneOk}
          aria-describedby={`${ids.phone}-hint`}
          className={inputClass}
        />
        <p id={`${ids.phone}-hint`} className={`${hintClass} ${!phoneOk ? 'text-[#a3214f]' : ''}`}>
          {phoneOk
            ? t(
                'Pour les clients quand l’assistant passe la main. Avec l’indicatif du pays, par exemple +1 415 555 0123.',
                'For customers when the assistant hands over. Include the country code, for example +1 415 555 0123.',
              )
            : t(
                'Écrivez le numéro avec l’indicatif du pays, par exemple +33 6 12 34 56 78.',
                'Write the number with its country code, for example +33 6 12 34 56 78.',
              )}
        </p>
      </div>

      <button type="submit" disabled={busy || !ready} className={primaryButton}>
        {busy
          ? t('Création de la boutique…', 'Creating your shop…')
          : t('Créer ma boutique', 'Create my shop')}
      </button>
    </form>
  );
}

function ProductStep({
  busy,
  lang,
  currency,
  onSubmit,
  onSkip,
}: {
  busy: boolean;
  lang: Lang;
  currency: string;
  onSubmit: (body: unknown) => void;
  onSkip: () => void;
}) {
  const t = translator(lang);
  const ids = { title: useId(), price: useId(), stock: useId() };
  const [title, setTitle] = useState('');
  const [price, setPrice] = useState('');
  const [stock, setStock] = useState('1');

  let minor: number | null = null;
  try {
    const value = toMinor(price.trim().replace(',', '.'), currency);
    minor = value > 0 ? value : null;
  } catch {
    minor = null;
  }
  const priceInvalid = price.trim() !== '' && minor === null;
  const ready = title.trim().length >= 2 && minor !== null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || minor === null) return;
    onSubmit({
      title: title.trim(),
      price: { amount: minor, currency },
      variants: [{ options: {}, on_hand: Math.max(0, Number(stock) || 0) }],
    });
  }

  return (
    <form className="flex flex-col gap-10 max-w-lg" onSubmit={submit}>
      <div>
        <h1 className="pv-serif text-4xl md:text-5xl font-light mb-3">
          {t('Ajoutez un premier produit', 'Add a first product')}
        </h1>
        <p className="pv-sans text-sm text-black/60 leading-relaxed">
          {t(
            'Le nom et le prix suffisent. Photos, tailles et description se complètent depuis le catalogue, ou en envoyant une photo à Selly.',
            'A name and a price are enough. Add photos, sizes and a description from the catalog, or send Selly a photo.',
          )}
        </p>
      </div>
      <div>
        <label htmlFor={ids.title} className={labelClass}>
          {t('Nom du produit', 'Product name')}
        </label>
        <input
          id={ids.title}
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="grid grid-cols-2 gap-8">
        <div>
          <label htmlFor={ids.price} className={labelClass}>
            {t('Prix', 'Price')} ({currency})
          </label>
          <input
            id={ids.price}
            type="text"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder={currencyExponent(currency) === 0 ? '1500' : '24.00'}
            aria-invalid={priceInvalid}
            aria-describedby={`${ids.price}-hint`}
            className={inputClass}
          />
          <p
            id={`${ids.price}-hint`}
            className={`${hintClass} ${priceInvalid ? 'text-[#a3214f]' : ''}`}
          >
            {t(
              `Un montant en ${currency}, sans symbole.`,
              `An amount in ${currency}, without a symbol.`,
            )}
          </p>
        </div>
        <div>
          <label htmlFor={ids.stock} className={labelClass}>
            {t('En stock', 'In stock')}
          </label>
          <input
            id={ids.stock}
            type="number"
            inputMode="numeric"
            min="0"
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            className={inputClass}
          />
        </div>
      </div>
      <button type="submit" disabled={busy || !ready} className={primaryButton}>
        {busy ? t('Ajout…', 'Adding…') : t('Ajouter le produit', 'Add the product')}
      </button>
      <button type="button" disabled={busy} onClick={onSkip} className={`${linkButton} self-start`}>
        {t('Plus tard', 'Skip for now')}
      </button>
    </form>
  );
}

function PayoutsStep({ lang, onSkip }: { lang: Lang; onSkip: () => void }) {
  const t = translator(lang);
  const passwordId = useId();
  const [busy, setBusy] = useState(false);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  /** Goes to Stripe. Core wants a recent password check first: the field below collects it. */
  async function connect(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (needPassword && password) {
        await api('/auth/step-up', { method: 'POST', body: { password } });
      }
      const { url } = await api<{ url: string }>('/vendors/me/payouts/onboarding', {
        method: 'POST',
        body: {},
      });
      window.location.assign(url);
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'STEP_UP_REQUIRED') {
        setNeedPassword(true);
        setError(null);
      } else {
        setError(describeError(err, lang));
      }
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-10 max-w-lg" onSubmit={connect}>
      <div>
        <h1 className="pv-serif text-4xl md:text-5xl font-light mb-3">
          {t('Recevez vos paiements', 'Get paid')}
        </h1>
        <p className="pv-sans text-sm text-black/60 leading-relaxed">
          {t(
            'Vos clients paient par carte avec Stripe, et Stripe verse l’argent sur votre compte bancaire. Selly ne détient jamais vos fonds.',
            'Customers pay by card through Stripe, and Stripe pays you out to your bank account. Selly never holds your money.',
          )}
        </p>
      </div>
      <ul className="pv-sans text-sm text-black/70 leading-relaxed space-y-3">
        <Bullet>
          {t(
            'Stripe vous demande quelques informations : identité, compte bancaire.',
            'Stripe asks for a few details: identity and a bank account.',
          )}
        </Bullet>
        <Bullet>
          {t(
            'Vous pouvez préparer votre boutique d’abord : elle ne peut simplement pas encaisser avant.',
            'You can prepare your shop first: it just cannot take payments until this is done.',
          )}
        </Bullet>
        <Bullet>
          {t(
            'Vous pourrez le faire plus tard, dans Versements.',
            'You can do this later in Payouts.',
          )}
        </Bullet>
      </ul>
      {error && (
        <p role="alert" className="pv-sans text-sm text-[#a3214f]">
          {error}
        </p>
      )}
      {needPassword && (
        <div>
          <label htmlFor={passwordId} className={labelClass}>
            {t('Confirmez votre mot de passe', 'Confirm your password')}
          </label>
          <input
            id={passwordId}
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputClass}
          />
        </div>
      )}
      <button
        type="submit"
        disabled={busy || (needPassword && !password)}
        className={primaryButton}
      >
        {busy
          ? t('Ouverture de Stripe…', 'Opening Stripe…')
          : t('Configurer avec Stripe', 'Set up with Stripe')}
      </button>
      <button type="button" disabled={busy} onClick={onSkip} className={`${linkButton} self-start`}>
        {t('Plus tard, dans Versements', 'Skip for now, I will do it in Payouts')}
      </button>
    </form>
  );
}

function DoneStep({ vendor, lang }: { vendor: Vendor; lang: Lang }) {
  const t = translator(lang);
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator.share === 'function'), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(vendor.store_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the link is on screen to copy by hand.
    }
  }

  async function share() {
    try {
      await navigator.share({ title: vendor.display_name, url: vendor.store_url });
    } catch {
      // The vendor closed the share sheet.
    }
  }

  return (
    <div className="flex flex-col gap-10 max-w-lg">
      <div>
        <p className="pv-sans text-xs uppercase tracking-[0.3em] font-medium text-[#E3342F] mb-6 flex items-center gap-4">
          <span className="w-8 h-px bg-[#E3342F]" />
          {vendor.accepting_orders
            ? t('Vous êtes en ligne', 'You are live')
            : t('Votre essai gratuit a commencé', 'Your free trial has started')}
        </p>
        <h1 className="pv-serif text-4xl md:text-6xl font-light leading-[1.05] mb-4">
          {vendor.display_name} {t('est', 'is')}{' '}
          <span className="italic text-[#8AAE4A]">
            {vendor.accepting_orders ? t('ouverte', 'open') : t('prête', 'ready')}
          </span>
        </h1>
        <p className="pv-sans text-sm text-black/60 leading-relaxed">
          {vendor.accepting_orders
            ? t(
                'Partagez ce lien là où vos clients vous trouvent : réseaux sociaux, messages, carte de visite.',
                'Share this link wherever your customers find you: social media, messages, your business card.',
              )
            : t(
                'Ajoutez des produits et personnalisez votre boutique. Tant que vous êtes connecté, le lien ci-dessous l’ouvre en aperçu.',
                'Add products and make it yours. While you are signed in, the link below opens your shop in preview.',
              )}
        </p>
      </div>

      <div>
        <p className={labelClass}>{t('Le lien de votre boutique', 'Your shop link')}</p>
        <a
          href={vendor.store_url}
          className="block pv-sans text-sm break-all border border-[#1111111f] bg-[#EAE7E0] px-4 py-3 hover:border-[#173B32] transition-colors"
        >
          {vendor.store_url}
        </a>
        <div className="flex gap-6 mt-2">
          <button type="button" onClick={copy} className={linkButton}>
            {copied ? t('Copié', 'Copied') : t('Copier le lien', 'Copy the link')}
          </button>
          {canShare && (
            <button type="button" onClick={share} className={linkButton}>
              {t('Partager', 'Share')}
            </button>
          )}
        </div>
      </div>

      {!vendor.accepting_orders && (
        <p className="pv-sans text-sm border border-[#1111111f] px-4 py-3 leading-relaxed">
          {t(
            'Les clients ne peuvent pas encore payer : configurez vos versements avec Stripe. ',
            'Customers cannot pay yet: set up payouts with Stripe. ',
          )}
          <Link href="/app/payouts" className="underline underline-offset-4">
            {t('Ouvrir Versements', 'Open Payouts')}
          </Link>
          .
        </p>
      )}

      <Link href="/app" className={`${primaryButton} inline-flex items-center justify-center`}>
        {t('Aller à mon tableau de bord', 'Go to my dashboard')}
      </Link>
      <p className="pv-sans text-xs text-black/50">
        {t(
          'Ensuite : ajoutez vos produits depuis le tableau de bord.',
          'Next: add your products from the dashboard.',
        )}
      </p>
    </div>
  );
}
