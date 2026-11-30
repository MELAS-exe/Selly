// Languages of the agent's fixed texts (handoff notice, undo messages, notifications, the demo providers).
// The model itself mirrors the customer's language; this is for the sentences that code writes.
// English is the default. French, Spanish and Portuguese are written out; any other language gets English.

export type Lang = 'en' | 'fr' | 'es' | 'pt';
export const LANG_NAMES: Record<Lang, string> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  pt: 'Portuguese',
};

/** `fr-CA` is French, `es-MX` Spanish, `pt-BR` Portuguese; anything else (or nothing) is English. */
export function langOfLocale(locale?: string | null): Lang {
  const l = (locale ?? '').toLowerCase().slice(0, 2);
  return l === 'fr' || l === 'es' || l === 'pt' ? l : 'en';
}

const WORDS: Record<Lang, RegExp> = {
  en: /\b(?:the|you|your|do|does|have|has|is|are|can|could|my|what|how|much|many|want|would|like|size|deliver|delivery|please|hello|hi|hey|thanks|thank|price|order|with|for|any|this|that|there)\b/g,
  fr: /\b(?:le|la|les|vous|est|avez|je|j|un|une|des|du|de|pour|combien|bonjour|bonsoir|salut|svp|stp|merci|prix|commande|livraison|taille|pointure|voudrais|veux|quel|quelle|oui|non|et|ou|avec|dans|sur|ce|cette|ces|il|elle|mon|ma|mes|moins|cher)\b/g,
  es: /\b(?:el|los|las|usted|ustedes|tienen|tiene|hola|buenas|gracias|precio|pedido|entrega|talla|quiero|quisiera|cu[aá]nto|cu[aá]nta|cuesta|por|favor|para|con|una|uno|unos|unas|es|est[aá]|que|qu[eé]|y|en|mi|me|m[aá]s|barato|d[oó]nde)\b|[ñ¿¡]/g,
  pt: /\b(?:o|os|as|voc[eê]|voc[eê]s|tem|t[eê]m|ol[aá]|oi|obrigad[oa]|pre[cç]o|pedido|entrega|tamanho|quero|queria|quanto|custa|por|favor|para|com|uma|um|uns|umas|[eé]|est[aá]|que|qu[eê]|e|em|meu|minha|mais|barato|onde|n[aã]o|sim)\b|[ãõ]/g,
};

/**
 * The language of a message, or undefined when it is too short or too mixed to tell. A rough count of
 * common words: the model does the real understanding, this only picks the language of fixed texts.
 */
export function detectLang(text: string): Lang | undefined {
  const t = text.toLowerCase();
  const scores = (Object.keys(WORDS) as Lang[]).map((lang) => ({
    lang,
    n: (t.match(WORDS[lang]) ?? []).length,
  }));
  scores.sort((a, b) => b.n - a.n);
  const [best, second] = scores as [(typeof scores)[number], (typeof scores)[number]];
  if (best.n === 0 || best.n === second.n) return undefined;
  return best.lang;
}

/** A fixed text in the wanted language; English when that language has no entry. */
export function pick(lang: Lang, texts: { en: string } & Partial<Record<Lang, string>>): string {
  return texts[lang] ?? texts.en;
}

/** The language for a reply to a customer: their own words first, the shop's locale otherwise. */
export function replyLang(customerText: string, shopLocale?: string | null): Lang {
  return detectLang(customerText) ?? langOfLocale(shopLocale);
}
