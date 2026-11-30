// The opening words of a shop page (branding.hero). Shared by the storefront and the preview in the settings, so the
// vendor sees exactly what customers will.

import type { Lang } from './i18n';

export interface HeroTexts {
  eyebrow: string | null;
  title: string | null;
  text: string | null;
  cta: string | null;
}

const FR = {
  title: 'Des belles choses, tout près de vous.',
  cta: 'Voir la sélection',
  eyebrow: (name: string) => `Bienvenue chez ${name}`,
  text: (name: string) =>
    `Choisissez, posez vos questions à Selly, et payez en toute sécurité par carte chez ${name}.`,
};
const EN = {
  title: 'Lovely things, close to you.',
  cta: 'See the selection',
  eyebrow: (name: string) => `Welcome to ${name}`,
  text: (name: string) => `Browse, ask Selly your questions, and pay securely by card at ${name}.`,
};
const copyFor = (lang: Lang) => (lang === 'fr' ? FR : EN);

/** The defaults, in English unless a language is given. */
export const DEFAULT_TITLE = EN.title;
export const DEFAULT_CTA = EN.cta;
export const defaultEyebrow = (name: string, lang: Lang = 'en') => copyFor(lang).eyebrow(name);
export const defaultText = (name: string, lang: Lang = 'en') => copyFor(lang).text(name);
/**
 * The big title in two parts: the second shows in the accent colour, in italics. It starts after the first line
 * break, or else after the first comma (the comma stays on the first part). No comma: one plain line.
 */
export function splitTitle(title: string): [string, string] {
  const nl = title.indexOf('\n');
  if (nl >= 0) return [title.slice(0, nl).trim(), title.slice(nl + 1).trim()];
  const comma = title.indexOf(',');
  if (comma >= 0 && title.slice(comma + 1).trim())
    return [title.slice(0, comma + 1), title.slice(comma + 1).trim()];
  return [title.trim(), ''];
}

/** What the shop page shows: the vendor's words, or the defaults for the lines they left empty. */
export function heroCopy(name: string, hero?: Partial<HeroTexts> | null, lang: Lang = 'en') {
  const d = copyFor(lang);
  return {
    eyebrow: hero?.eyebrow?.trim() || d.eyebrow(name),
    title: splitTitle(hero?.title?.trim() || d.title),
    text: hero?.text?.trim() || d.text(name),
    cta: hero?.cta?.trim() || d.cta,
  };
}
