'use client';

// Security: the signed-in devices (GET /auth/sessions, DELETE /auth/sessions/:id) and the password change
// (POST /auth/password/change, which signs the other devices out).

import { type FormEvent, useState } from 'react';
import { MIN_PASSWORD_LENGTH } from '@/lib/auth-form';
import type { AuthResponse } from '@/lib/vendor-types';
import { useT } from '../../lang';
import { errorText, useDashboard, useResource } from '../data';
import { fmtAgo } from '../format';
import { Failed, Loading, PageTitle, PanelHead } from '../ui';

interface SessionItem {
  id: string;
  device_label: string | null;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

export function Security() {
  const t = useT();
  const { mutate } = useDashboard();
  const me = useResource<AuthResponse>('/auth/me');
  const sessions = useResource<{ data: SessionItem[] }>('/auth/sessions');

  return (
    <>
      <PageTitle
        eyebrow={t('Votre compte · accès', 'Your account · access')}
        title={t('Sécurité', 'Security')}
        description={t(
          'Votre mot de passe et les appareils connectés. Déconnectez un appareil perdu ou prêté.',
          'Your password and the devices signed in. Sign out a lost or borrowed device.',
        )}
      />
      <div className="page-grid">
        <section className="panel">
          <PanelHead
            title={t('Mot de passe', 'Password')}
            sub={
              me.data
                ? me.data.account.email
                : t('Changer votre mot de passe', 'Change your password')
            }
          />
          <PasswordForm />
        </section>
        <section className="panel">
          <PanelHead
            title={t('Appareils connectés', 'Signed-in devices')}
            sub={t(
              'Chaque téléphone ou ordinateur ouvert sur votre boutique',
              'Every phone or computer signed in to your shop',
            )}
          />
          {sessions.error && !sessions.data ? (
            <Failed error={sessions.error} retry={sessions.reload} />
          ) : !sessions.data ? (
            <Loading rows={2} />
          ) : (
            <div className="info-list">
              {sessions.data.data.map((s) => (
                <div className="info-row" key={s.id}>
                  <span style={{ display: 'block' }}>
                    <b style={{ display: 'block', color: 'var(--ink)' }}>
                      {s.device_label ?? t('Appareil', 'Device')}
                      {s.current ? t(' · celui-ci', ' · this one') : ''}
                    </b>
                    {t('Vu', 'Seen')} {fmtAgo(s.last_seen_at)}
                  </span>
                  {!s.current && (
                    <button
                      type="button"
                      className="button small"
                      onClick={() =>
                        mutate(
                          `/auth/sessions/${s.id}`,
                          { method: 'DELETE' },
                          t('Appareil déconnecté.', 'Device signed out.'),
                        ).catch(() => {})
                      }
                    >
                      {t('Déconnecter', 'Sign out')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function PasswordForm() {
  const t = useT();
  const { request, flash, refresh } = useDashboard();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const tooShort = next.length > 0 && next.length < MIN_PASSWORD_LENGTH;
  const mismatch = again.length > 0 && again !== next;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next.length < MIN_PASSWORD_LENGTH || next !== again) return;
    setBusy(true);
    setError(null);
    try {
      await request('/auth/password/change', {
        method: 'POST',
        body: { current_password: current, new_password: next },
      });
      setCurrent('');
      setNext('');
      setAgain('');
      flash(
        t(
          'Mot de passe changé. Les autres appareils sont déconnectés.',
          'Password changed. Your other devices were signed out.',
        ),
      );
      refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form style={{ padding: '4px 22px 22px' }} onSubmit={submit}>
      <label className="form-label" htmlFor="pw-current">
        {t('Mot de passe actuel', 'Current password')}
      </label>
      <input
        id="pw-current"
        className="form-control"
        type="password"
        autoComplete="current-password"
        required
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
      />
      <label className="form-label" htmlFor="pw-new">
        {t('Nouveau mot de passe', 'New password')}
      </label>
      <input
        id="pw-new"
        className="form-control"
        type="password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        value={next}
        onChange={(e) => setNext(e.target.value)}
        aria-invalid={tooShort}
        aria-describedby="pw-hint"
      />
      <p className={tooShort ? 'form-error' : 'form-hint'} id="pw-hint">
        {t(
          `Au moins ${MIN_PASSWORD_LENGTH} caractères.`,
          `At least ${MIN_PASSWORD_LENGTH} characters.`,
        )}
      </p>
      <label className="form-label" htmlFor="pw-again">
        {t('Confirmer le nouveau mot de passe', 'Confirm the new password')}
      </label>
      <input
        id="pw-again"
        className="form-control"
        type="password"
        autoComplete="new-password"
        required
        value={again}
        onChange={(e) => setAgain(e.target.value)}
        aria-invalid={mismatch}
      />
      {mismatch && (
        <p className="form-error">
          {t('Les deux mots de passe ne correspondent pas.', 'The two passwords do not match.')}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button
          type="submit"
          className="button primary small"
          disabled={busy || !current || next.length < MIN_PASSWORD_LENGTH || next !== again}
        >
          {busy ? t('Enregistrement…', 'Saving…') : t('Changer le mot de passe', 'Change password')}
        </button>
      </div>
    </form>
  );
}
