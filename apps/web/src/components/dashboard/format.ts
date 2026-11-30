// Numbers, dates and labels of the dashboard, in the vendor's language (English unless the shop's locale is French:
// lib/i18n.ts). Dates use the browser's time zone. The frame sets the language and locale once the vendor is known
// (setDashboardLang); the dashboard runs in the browser only, for one vendor at a time.
import { formatMoney } from '@selly/money';
import { type Lang, translator } from '@/lib/i18n';
import type { ConversationMode, Money, Options, OrderStatus, VendorOrder } from './types';

let lang: Lang = 'en';
let locale: string | undefined;
const tag = () => locale ?? (lang === 'fr' ? 'fr-FR' : 'en-US');

/** t(fr, en) in the dashboard's language, for code outside React components. */
export const t = (fr: string, en: string) => translator(lang)(fr, en);

/** The dashboard's language and number/date locale, from the vendor's locale (shell.tsx). */
export function setDashboardLang(next: Lang, nextLocale?: string | null) {
  lang = next;
  locale = nextLocale || undefined;
}
export const dashboardLang = () => lang;

const int = () => new Intl.NumberFormat(tag());
export const fmtInt = (n: number) => int().format(n);

/** An amount in minor units and its ISO 4217 currency, as the vendor reads it ($12.50). */
export const fmtMoney = (m: Money) => {
  try {
    return formatMoney(m.amount, m.currency, tag());
  } catch {
    return `${int().format(m.amount)} ${m.currency}`;
  }
};

/** { size: "42", color: "black" } to "Size 42, black". */
export function formatOptions(options: Options): string {
  return Object.entries(options)
    .map(([k, v]) => (k === 'size' ? `${t('Taille', 'Size')} ${v}` : v))
    .join(', ');
}

/** "28.5k" for chart axes. */
export function fmtShort(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toLocaleString(tag(), { maximumFractionDigits: 1 })}M`;
  if (n >= 1000) return `${(n / 1000).toLocaleString(tag(), { maximumFractionDigits: 1 })}k`;
  return String(n);
}

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(tag(), o);
const dayFmt = () => fmt({ day: 'numeric', month: 'short' });

export const fmtDay = (iso: string) => dayFmt().format(new Date(iso));
export const fmtMonth = (iso: string) =>
  fmt({ timeZone: 'UTC', month: 'short' }).format(new Date(`${iso}T00:00:00Z`));
export const fmtTime = (iso: string) =>
  fmt({ hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const fmtLongDate = (iso: string) =>
  fmt({ day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
export const fmtToday = (now = new Date()) => {
  const s = fmt({ weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function sameDay(a: Date, b: Date) {
  return dayFmt().format(a) === dayFmt().format(b) && a.getUTCFullYear() === b.getUTCFullYear();
}

/** "Today, 10:42", "Yesterday, 17:36", "Nov 12, 09:18" ("Aujourd’hui, 10:42"… in French). */
export function fmtWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const yesterday = new Date(now.getTime() - 86_400_000);
  const day = sameDay(d, now)
    ? t('Aujourd’hui', 'Today')
    : sameDay(d, yesterday)
      ? t('Hier', 'Yesterday')
      : fmtDay(iso);
  return `${day}, ${fmtTime(iso)}`;
}

/** "just now", "4 min ago", "3 h ago", then the date ("à l’instant", "il y a 4 min"… in French). */
export function fmtAgo(iso: string, now = new Date()): string {
  const s = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 1000);
  if (s < 60) return t('à l’instant', 'just now');
  if (s < 3600) return t(`il y a ${Math.floor(s / 60)} min`, `${Math.floor(s / 60)} min ago`);
  if (s < 86_400) return t(`il y a ${Math.floor(s / 3600)} h`, `${Math.floor(s / 3600)} h ago`);
  return fmtWhen(iso, now);
}

/** Whole days from now to a date, rounded up ("3 days left"). */
export function daysUntil(iso: string, now = new Date()): number {
  return Math.ceil((new Date(iso).getTime() - now.getTime()) / 86_400_000);
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('') || '·';

type Tone = 'paid' | 'pending' | 'ready' | 'alert' | 'muted';

/** Badge class and label of an order, attention first: a double or stockless payment needs a refund. */
export function orderBadge(o: Pick<VendorOrder, 'status' | 'attention'>): {
  tone: Tone;
  label: string;
} {
  if (o.attention === 'paid_twice')
    return { tone: 'alert', label: t('Payée deux fois', 'Paid twice') };
  if (o.attention === 'paid_without_stock')
    return { tone: 'alert', label: t('Payée sans stock', 'Paid without stock') };
  return ORDER_STATUS[o.status];
}

/** An order's status as a badge, in the dashboard's language (read at use, not at load). */
export const ORDER_STATUS = {
  get pending_payment() {
    return { tone: 'pending' as Tone, label: t('Attente paiement', 'Awaiting payment') };
  },
  get paid() {
    return { tone: 'paid' as Tone, label: t('Payée · à expédier', 'Paid · to ship') };
  },
  get fulfilled() {
    return { tone: 'ready' as Tone, label: t('Expédiée', 'Shipped') };
  },
  get expired() {
    return { tone: 'muted' as Tone, label: t('Expirée', 'Expired') };
  },
  get cancelled() {
    return { tone: 'muted' as Tone, label: t('Annulée', 'Cancelled') };
  },
} satisfies Record<OrderStatus, { tone: Tone; label: string }>;

export const MODE_LABEL = {
  get bot() {
    return t('L’assistant répond', 'The assistant replies');
  },
  get human() {
    return t('Vous avez la main', 'You have the conversation');
  },
  get paused() {
    return t('Assistant en pause', 'Assistant paused');
  },
} satisfies Record<ConversationMode, string>;

export function itemsLine(o: Pick<VendorOrder, 'items'>): string {
  const [first, ...rest] = o.items;
  if (!first) return '';
  const opts = formatOptions(first.options);
  const head = `${first.title}${opts ? ` · ${opts}` : ''}${first.quantity > 1 ? ` × ${first.quantity}` : ''}`;
  const more = rest.length;
  return more ? `${head} + ${more} ${t(`autre${more > 1 ? 's' : ''}`, 'more')}` : head;
}
