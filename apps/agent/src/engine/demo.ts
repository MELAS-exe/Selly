// A rule-based provider for the local demo (LLM_PRIMARY=demo): no API key, no model.
// It searches the catalog for whatever the customer writes and reads back the result, so the web
// widget can be built against real-looking replies. It is not an agent; use a real model for that.
// Replies are in English, and in French, Spanish or Portuguese when the customer writes in them.

import type { SearchResult } from '../core/types';
import { detectLang, type Lang, pick } from '../i18n';
import type { LlmBlock, LlmProvider, LlmRequest, LlmResponse } from './llm';
import { formatAmount } from './money';

let seq = 0;
const STOPWORDS = new Set(
  [
    // English
    'hello hi hey please do you have there any is are the a an of in for how much price size available i want would like looking looking for me it',
    // French
    'bonjour salut salam svp stp vous avez est ce que il y a des une un le la les en du de dispo disponible combien prix taille pointure je veux voudrais cherche',
    // Spanish and Portuguese
    'hola buenas tienen tiene cuanto cuánto cuesta precio talla quiero quisiera busco olá ola oi tem quanto custa preço preco tamanho queria procuro',
  ]
    .join(' ')
    .split(' '),
);

/** What the last person message says, without tool results and the engine's own bracketed notes. */
function personText(req: LlmRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i];
    if (m?.role !== 'user') continue;
    const text = m.content
      .map((b) => (b.type === 'text' && !b.text.startsWith('[') ? b.text : ''))
      .join(' ')
      .trim();
    if (text) return text;
  }
  return '';
}

function shopLocale(req: LlmRequest): string {
  const m = /<shop>(.*?)<\/shop>/s.exec(req.system.dynamic);
  try {
    return m ? ((JSON.parse(m[1] as string) as { locale?: string }).locale ?? 'en-US') : 'en-US';
  } catch {
    return 'en-US';
  }
}

export class DemoProvider implements LlmProvider {
  readonly name = 'demo';

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const last = req.messages.at(-1);
    const toolResult = last?.content.find((b) => b.type === 'tool_result');
    const lang = detectLang(personText(req)) ?? 'en';
    let content: LlmBlock[];
    if (req.purpose !== 'reply') {
      content = [{ type: 'text', text: req.jsonSchema ? '{}' : '' }];
    } else if (toolResult && toolResult.type === 'tool_result') {
      content = [{ type: 'text', text: describe(toolResult.content, lang, shopLocale(req)) }];
    } else if (!req.tools?.some((t) => t.name === 'search_products')) {
      content = [
        {
          type: 'text',
          text: pick(lang, {
            en: 'Demo mode: the vendor assistant needs a real model (LLM_PRIMARY).',
            fr: 'Mode démo : l’assistant du vendeur a besoin d’un vrai modèle (LLM_PRIMARY).',
            es: 'Modo demo: el asistente del vendedor necesita un modelo real (LLM_PRIMARY).',
            pt: 'Modo demo: o assistente do vendedor precisa de um modelo real (LLM_PRIMARY).',
          }),
        },
      ];
    } else {
      const text = last?.content.map((b) => (b.type === 'text' ? b.text : '')).join(' ') ?? '';
      const lower = text.toLowerCase();
      if (/livr|deliver|zone|entrega|env[ií]o/.test(lower)) {
        content = [
          {
            type: 'tool_use',
            id: `demo_${++seq}`,
            name: 'get_shop_info',
            input: { topic: 'delivery' },
          },
        ];
      } else {
        const size = /\b(3[4-9]|4[0-6]|xs|s|m|l|xl)\b/i.exec(text)?.[1];
        const words = lower
          .replace(/[^\p{L}\p{N} ]/gu, ' ')
          .split(/\s+/)
          .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
        content = [
          {
            type: 'tool_use',
            id: `demo_${++seq}`,
            name: 'search_products',
            input: { query: words.join(' ') || text || 'new arrivals', ...(size ? { size } : {}) },
          },
        ];
      }
    }
    return {
      content,
      stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      model: 'demo',
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

function describe(json: string, lang: Lang, locale: string): string {
  const data = JSON.parse(json) as Partial<SearchResult> & {
    zones?: { label: string; fee: { amount: number; currency: string } }[];
  };
  if (data.zones) {
    const zones = data.zones.map((z) => `${z.label}: ${formatAmount(z.fee, locale)}`).join(', ');
    return pick(lang, {
      en: `We deliver to ${zones}. Store pickup is also available.`,
      fr: `Nous livrons à ${zones}. Le retrait en boutique est aussi possible.`,
      es: `Entregamos en ${zones}. También puede recoger en la tienda.`,
      pt: `Entregamos em ${zones}. Também pode retirar na loja.`,
    });
  }
  const results = data.results ?? [];
  if (results.length === 0)
    return pick(lang, {
      en: 'I could not find that item. Could you describe it differently?\nButtons: See new arrivals',
      fr: 'Je n’ai pas trouvé cet article. Pouvez-vous le décrire autrement ?\nBoutons: Voir les nouveautés',
      es: 'No encontré ese artículo. ¿Puede describirlo de otra forma?\nBotones: Ver novedades',
      pt: 'Não encontrei esse artigo. Pode descrevê-lo de outra forma?\nBotões: Ver novidades',
    });
  const first = results[0] as SearchResult['results'][number];
  const inStock = first.variants
    .filter((v) => v.available > 0)
    .map((v) => Object.values(v.options).join(' '))
    .join(', ');
  const price = formatAmount(first.price, locale);
  return pick(lang, {
    en: `${first.title}: ${price}. ${inStock ? `Available in ${inStock}.` : 'Out of stock for now.'}\nButtons: Order | Other models`,
    fr: `${first.title} : ${price}. ${inStock ? `Disponible en ${inStock}.` : 'Il est en rupture pour le moment.'}\nBoutons: Commander | Autres modèles`,
    es: `${first.title}: ${price}. ${inStock ? `Disponible en ${inStock}.` : 'Agotado por ahora.'}\nBotones: Pedir | Otros modelos`,
    pt: `${first.title}: ${price}. ${inStock ? `Disponível em ${inStock}.` : 'Esgotado por enquanto.'}\nBotões: Pedir | Outros modelos`,
  });
}
