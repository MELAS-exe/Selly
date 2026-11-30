// Browser calls to /api/v1, proxied to core or agent by the rewrites in next.config.ts.
import { type Lang, translator } from './i18n';
import type { Problem } from './types';

export class ApiError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.detail ?? problem.title);
  }
}

export async function api<T>(
  path: string,
  init: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    idempotencyKey?: string;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? 'GET',
      signal: init.signal,
      headers: {
        accept: 'application/json',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init.idempotencyKey ? { 'idempotency-key': init.idempotencyKey } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError({ type: 'about:blank', title: 'Network', status: 0, code: 'NETWORK' });
  }
  // 204 No Content (sign out, unlink): nothing to read.
  if (res.status === 204) return undefined as T;
  if (res.ok) return (await res.json()) as T;
  const problem = (await res.json().catch(() => null)) as Problem | null;
  throw new ApiError(
    problem?.code
      ? problem
      : { type: 'about:blank', title: res.statusText, status: res.status, code: 'UNKNOWN' },
  );
}

/**
 * A sentence for each problem code (design.md section 4), in English unless `lang` is 'fr'. Shop and sign-in forms
 * show it as is. Unknown codes get the generic line, never core's internals.
 */
export function problemMessage(p: Problem, lang: Lang = 'en'): string {
  const t = translator(lang);
  switch (p.code) {
    case 'OUT_OF_STOCK':
      return t(
        'Un article n’est plus disponible en quantité suffisante. Ajustez votre panier.',
        'An item is no longer available in the quantity you chose. Adjust your cart.',
      );
    case 'PRICE_CHANGED':
      return t(
        'Le prix a changé depuis votre dernier calcul. Vérifiez le nouveau total.',
        'The price has changed since you last checked. Review the new total.',
      );
    case 'PAYMENT_UNAVAILABLE':
    case 'PROVIDER_TIMEOUT':
      return t(
        'Paiement momentanément indisponible. Réessayez dans un instant.',
        'Payment is briefly unavailable. Try again in a moment.',
      );
    case 'CHECKOUT_EXPIRED':
      return t(
        'Cette page de paiement a expiré. Recommencez votre commande.',
        'This payment page has expired. Start your order again.',
      );
    case 'TOO_MANY_PENDING_ORDERS':
      return t(
        'Vous avez déjà des commandes en attente de paiement. Payez-les ou attendez leur expiration.',
        'You already have orders waiting for payment. Pay them or wait for them to expire.',
      );
    case 'RATE_LIMITED':
      return t(
        'Trop de tentatives. Patientez un instant et réessayez.',
        'Too many attempts. Wait a moment and try again.',
      );
    case 'STORE_PAUSED':
      return t('Boutique momentanément fermée.', 'This shop is temporarily closed.');
    case 'ORDERS_NOT_OPEN':
      return t(
        'Cette boutique ne prend pas encore de commandes en ligne. Contactez le vendeur.',
        'This shop is not taking online orders yet. Contact the seller.',
      );
    case 'INVALID_CREDENTIALS':
      return t('E-mail ou mot de passe incorrect.', 'Incorrect email or password.');
    case 'EMAIL_TAKEN':
      return t(
        'Un compte existe déjà avec cet e-mail. Connectez-vous.',
        'An account with this email already exists. Sign in instead.',
      );
    case 'RESET_TOKEN_INVALID':
      return t(
        'Ce lien de réinitialisation a expiré ou a déjà servi. Demandez-en un nouveau.',
        'This reset link has expired or was already used. Request a new one.',
      );
    case 'VALIDATION_FAILED':
      return t(
        'Certaines informations sont incomplètes. Vérifiez le formulaire.',
        'Some information is missing or invalid. Check the form.',
      );
    case 'NETWORK':
      return t(
        'Pas de connexion. Vérifiez votre réseau et réessayez.',
        'No connection. Check your network and try again.',
      );
    default:
      return t('Une erreur s’est produite. Réessayez.', 'Something went wrong. Try again.');
  }
}
