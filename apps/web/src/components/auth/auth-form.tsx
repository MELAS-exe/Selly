'use client';

// Email and password forms: sign in, sign up, ask for a reset link, choose a new password (design.md section 4).
// These pages sit outside the dashboard, so there is no vendor language yet: English, or French when the browser
// asks for it.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { deviceLabel, looksLikeEmail, MIN_PASSWORD_LENGTH } from '@/lib/auth-form';
import { ApiError, api, problemMessage } from '@/lib/browser-api';
import { type Lang, translator } from '@/lib/i18n';
import type { AuthResponse } from '@/lib/vendor-types';

const inputClass =
  'peer w-full bg-transparent border-b border-[#11111130] py-2 px-0 pv-sans text-sm tracking-wider text-[#111] focus:outline-none focus:border-[#173B32] transition-colors rounded-none min-h-11';
const labelClass = 'block pv-sans text-[10px] uppercase tracking-widest text-black/50 mb-1';
const hintClass = 'pv-sans text-xs text-black/50 mt-1';
const primaryButton =
  'relative overflow-hidden pv-sans text-xs uppercase tracking-[0.2em] font-medium border border-[#173B32] bg-[#173B32] text-[#F6F4F0] py-4 px-8 w-full text-center min-h-12 hover:bg-transparent hover:text-[#173B32] transition-colors disabled:opacity-40 disabled:pointer-events-none cursor-pointer';
const linkClass = 'underline underline-offset-4 hover:text-[#173B32]';

/** English, or French for a browser set to French. Read after mount: the server cannot know. */
export function useBrowserLang(): Lang {
  const [lang, setLang] = useState<Lang>('en');
  useEffect(() => {
    if (navigator.language?.toLowerCase().startsWith('fr')) setLang('fr');
  }, []);
  return lang;
}

/** The sentence for a failed request: the mapped message for known codes, core's detail for field errors. */
function failureText(err: unknown, lang: Lang): string {
  if (err instanceof ApiError) {
    if (err.problem.code === 'VALIDATION_FAILED' && err.problem.detail) return err.problem.detail;
    return problemMessage(err.problem, lang);
  }
  return problemMessage({ type: 'about:blank', title: '', status: 0, code: 'UNKNOWN' }, lang);
}

function ErrorBox({ message }: { message: string | null }) {
  return (
    <div aria-live="assertive" role="alert" className="min-h-6">
      {message && (
        <p className="pv-sans text-sm text-[#a3214f] border border-[#a3214f]/30 px-4 py-3 mb-6">
          {message}
        </p>
      )}
    </div>
  );
}

function EmailField({
  id,
  value,
  onChange,
  label,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <input
        id={id}
        name="email"
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
      />
    </div>
  );
}

function PasswordField({
  id,
  value,
  onChange,
  label,
  autoComplete,
  hint,
  tooShort,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
  tooShort?: boolean;
}) {
  const [shown, setShown] = useState(false);
  const lang = useBrowserLang();
  const t = translator(lang);
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <div className="flex items-baseline gap-3 border-b border-[#11111130] focus-within:border-[#173B32] transition-colors">
        <input
          id={id}
          name={autoComplete === 'new-password' ? 'new-password' : 'password'}
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          minLength={autoComplete === 'new-password' ? MIN_PASSWORD_LENGTH : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          aria-invalid={tooShort}
          className="flex-1 min-w-0 bg-transparent py-2 pv-sans text-sm tracking-wider text-[#111] focus:outline-none min-h-11"
        />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-pressed={shown}
          className="pv-sans text-xs underline underline-offset-4 min-h-11 cursor-pointer"
        >
          {shown ? t('Masquer', 'Hide') : t('Afficher', 'Show')}
        </button>
      </div>
      {hint && (
        <p id={`${id}-hint`} className={`${hintClass} ${tooShort ? 'text-[#a3214f]' : ''}`}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** Sign in or create an account. `next` is already checked on the server: a path inside the dashboard. */
export function AuthForm({ mode, next }: { mode: 'login' | 'signup'; next: string | null }) {
  const router = useRouter();
  const lang = useBrowserLang();
  const t = translator(lang);
  const ids = { email: useId(), password: useId() };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signup = mode === 'signup';
  const tooShort = signup && password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const ready = looksLikeEmail(email) && password.length >= (signup ? MIN_PASSWORD_LENGTH : 1);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<AuthResponse>(signup ? '/auth/signup' : '/auth/login', {
        method: 'POST',
        body: { email: email.trim(), password, device_label: deviceLabel() },
      });
      // The answer says whether the account has a shop; ask /auth/me when it does not say.
      const vendor =
        res.vendor !== undefined ? res.vendor : (await api<AuthResponse>('/auth/me')).vendor;
      router.replace(vendor ? (next ?? '/app') : '/app/onboarding');
    } catch (err) {
      setError(failureText(err, lang));
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-8 w-full" onSubmit={submit} noValidate>
      <ErrorBox message={error} />
      <EmailField
        id={ids.email}
        value={email}
        onChange={setEmail}
        label={t('Adresse e-mail', 'Email address')}
      />
      <PasswordField
        id={ids.password}
        value={password}
        onChange={setPassword}
        label={t('Mot de passe', 'Password')}
        autoComplete={signup ? 'new-password' : 'current-password'}
        tooShort={tooShort}
        hint={
          signup
            ? t(
                `Au moins ${MIN_PASSWORD_LENGTH} caractères.`,
                `At least ${MIN_PASSWORD_LENGTH} characters.`,
              )
            : undefined
        }
      />
      <button type="submit" disabled={busy || !ready} className={primaryButton}>
        {busy
          ? signup
            ? t('Création du compte…', 'Creating your account…')
            : t('Connexion…', 'Signing in…')
          : signup
            ? t('Créer mon compte', 'Create my account')
            : t('Se connecter', 'Sign in')}
      </button>
      <div className="pv-sans text-xs text-black/60 flex flex-col gap-2">
        {signup ? (
          <p>
            {t('Déjà un compte ?', 'Already have an account?')}{' '}
            <Link
              href={next ? `/app/login?next=${encodeURIComponent(next)}` : '/app/login'}
              className={linkClass}
            >
              {t('Se connecter', 'Sign in')}
            </Link>
          </p>
        ) : (
          <>
            <p>
              <Link href="/forgot-password" className={linkClass}>
                {t('Mot de passe oublié ?', 'Forgot your password?')}
              </Link>
            </p>
            <p>
              {t('Nouveau sur Selly ?', 'New to Selly?')}{' '}
              <Link
                href={next ? `/app/signup?next=${encodeURIComponent(next)}` : '/app/signup'}
                className={linkClass}
              >
                {t('Créer un compte', 'Create an account')}
              </Link>
            </p>
          </>
        )}
      </div>
    </form>
  );
}

/** Asks for a reset link. Core always answers 202, so the screen never says whether the address has an account. */
export function ForgotPasswordForm() {
  const lang = useBrowserLang();
  const t = translator(lang);
  const emailId = useId();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!looksLikeEmail(email) || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password/forgot', { method: 'POST', body: { email: email.trim() } });
      setSent(true);
    } catch (err) {
      setError(failureText(err, lang));
    } finally {
      setBusy(false);
    }
  }

  if (sent)
    return (
      <div className="flex flex-col gap-6 w-full" role="status">
        <p className="pv-sans text-sm leading-relaxed border border-[#1111111f] px-4 py-3">
          {t(
            `Si un compte existe pour ${email.trim()}, un lien de réinitialisation vient d’être envoyé. Il est valable 1 heure.`,
            `If an account exists for ${email.trim()}, we just sent a reset link. It is valid for 1 hour.`,
          )}
        </p>
        <Link href="/app/login" className={`pv-sans text-xs ${linkClass}`}>
          {t('Retour à la connexion', 'Back to sign in')}
        </Link>
      </div>
    );

  return (
    <form className="flex flex-col gap-8 w-full" onSubmit={submit} noValidate>
      <ErrorBox message={error} />
      <EmailField
        id={emailId}
        value={email}
        onChange={setEmail}
        label={t('Adresse e-mail', 'Email address')}
      />
      <button type="submit" disabled={busy || !looksLikeEmail(email)} className={primaryButton}>
        {busy ? t('Envoi…', 'Sending…') : t('Envoyer le lien', 'Send the reset link')}
      </button>
      <p className="pv-sans text-xs text-black/60">
        <Link href="/app/login" className={linkClass}>
          {t('Retour à la connexion', 'Back to sign in')}
        </Link>
      </p>
    </form>
  );
}

/** Chooses a new password with the token from the emailed link. */
export function ResetPasswordForm({ token }: { token: string | null }) {
  const lang = useBrowserLang();
  const t = translator(lang);
  const ids = { password: useId(), again: useId() };
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(token === null);

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const mismatch = again.length > 0 && again !== password;
  const ready = !!token && password.length >= MIN_PASSWORD_LENGTH && password === again;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password/reset', { method: 'POST', body: { token, password } });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'RESET_TOKEN_INVALID') setExpired(true);
      setError(failureText(err, lang));
    } finally {
      setBusy(false);
    }
  }

  if (done)
    return (
      <div className="flex flex-col gap-6 w-full" role="status">
        <p className="pv-sans text-sm leading-relaxed border border-[#1111111f] px-4 py-3">
          {t(
            'Mot de passe changé. Vous avez été déconnecté partout : connectez-vous avec le nouveau.',
            'Password changed. You were signed out everywhere: sign in with the new one.',
          )}
        </p>
        <Link
          href="/app/login"
          className={`${primaryButton} inline-flex items-center justify-center`}
        >
          {t('Se connecter', 'Sign in')}
        </Link>
      </div>
    );

  if (expired)
    return (
      <div className="flex flex-col gap-6 w-full">
        <ErrorBox
          message={
            error ??
            t(
              'Ce lien de réinitialisation est absent, expiré ou déjà utilisé. Demandez-en un nouveau.',
              'This reset link is missing, expired or already used. Request a new one.',
            )
          }
        />
        <Link
          href="/forgot-password"
          className={`${primaryButton} inline-flex items-center justify-center`}
        >
          {t('Demander un nouveau lien', 'Request a new link')}
        </Link>
      </div>
    );

  return (
    <form className="flex flex-col gap-8 w-full" onSubmit={submit} noValidate>
      <ErrorBox message={error} />
      <PasswordField
        id={ids.password}
        value={password}
        onChange={setPassword}
        label={t('Nouveau mot de passe', 'New password')}
        autoComplete="new-password"
        tooShort={tooShort}
        hint={t(
          `Au moins ${MIN_PASSWORD_LENGTH} caractères.`,
          `At least ${MIN_PASSWORD_LENGTH} characters.`,
        )}
      />
      <PasswordField
        id={ids.again}
        value={again}
        onChange={setAgain}
        label={t('Confirmer le mot de passe', 'Confirm the password')}
        autoComplete="new-password"
        tooShort={mismatch}
        hint={
          mismatch
            ? t('Les mots de passe ne correspondent pas.', 'The passwords do not match.')
            : undefined
        }
      />
      <button type="submit" disabled={busy || !ready} className={primaryButton}>
        {busy ? t('Enregistrement…', 'Saving…') : t('Changer le mot de passe', 'Change password')}
      </button>
    </form>
  );
}
