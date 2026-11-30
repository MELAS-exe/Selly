import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { signEvent, verifyEventSignature } from '../chat/auth';
import { uuidv7 } from '../ids';
import { toLlmMessages } from '.';
import { extractQuickReplies, filterReply, unbackedAmounts } from './filter';
import { formatAmount, mentionsIn, parseMinor, totalsIn, withDisplay } from './money';

const opts = {
  appBaseUrl: 'https://app.selly.example',
  contactPhone: '+14155550100',
};

describe('output filter', () => {
  it('keeps our links and the vendor contact phone, drops other links and phone numbers', () => {
    const out = filterReply(
      'See https://app.selly.example/s/awa/p/dress or https://evil.example/x. Call +1 415 555 0100, or 77 123 45 67, or https://wa.me/221770000000',
      opts,
    );
    expect(out).toContain('https://app.selly.example/s/awa/p/dress');
    expect(out).toContain('+1 415 555 0100');
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('77 123 45 67');
    expect(out).not.toContain('wa.me');
  });

  it('drops every phone number when the shop has no contact phone', () => {
    expect(filterReply('Call +1 415 555 0100 now', { ...opts, contactPhone: null })).toBe(
      'Call now',
    );
  });

  it('keeps amounts such as $150.00 and 1 500,00 €', () => {
    expect(filterReply('It costs $150.00.', opts)).toBe('It costs $150.00.');
    expect(filterReply('Elle coûte 1 500,00 €.', opts)).toBe('Elle coûte 1 500,00 €.');
  });

  it('caps the length', () => {
    expect(filterReply('a'.repeat(5000), opts).length).toBeLessThanOrEqual(1000);
  });

  it('takes « Boutons » out of the sentence it ends, as gpt-oss writes it', () => {
    // Real replies from groq:openai/gpt-oss-120b (evaluation of 17 November).
    const r = extractQuickReplies(
      'Nous avons des baskets blanches en taille 41, à 200,00 $.\n\nSouhaitez‑vous une livraison ou un retrait en boutique ? Boutons: Livraison | Retrait',
    );
    expect(r.text).toBe(
      'Nous avons des baskets blanches en taille 41, à 200,00 $.\n\nSouhaitez‑vous une livraison ou un retrait en boutique ?',
    );
    expect(r.quickReplies.map((q) => q.label)).toEqual(['Livraison', 'Retrait']);
  });

  it('accepts bold, quotes and a marker that is not on the last line, and never leaves it in the text', () => {
    const r = extractQuickReplies('Shall I reserve it?\n**Buttons:** « Yes » | « No ».\nThanks!');
    expect(r.text).toBe('Shall I reserve it?\n\nThanks!');
    expect(r.quickReplies.map((q) => q.label)).toEqual(['Yes', 'No']);
    expect(extractQuickReplies('Hello, what are you looking for?')).toEqual({
      text: 'Hello, what are you looking for?',
      quickReplies: [],
    });
  });

  it('reads the marker in French, Spanish and Portuguese too', () => {
    expect(extractQuickReplies('Hola\nBotones: Pedir | Otros').quickReplies).toHaveLength(2);
    expect(extractQuickReplies('Olá\nBotões: Pedir | Outros').quickReplies).toHaveLength(2);
    expect(extractQuickReplies('Bonjour\nBoutons : Oui | Non').quickReplies).toHaveLength(2);
  });

  it('turns a trailing Buttons line into at most 4 quick replies', () => {
    const r = extractQuickReplies(
      'Shall I reserve it?\nButtons: Order | Other sizes | Delivery | Price | Too many',
    );
    expect(r.text).toBe('Shall I reserve it?');
    expect(r.quickReplies).toEqual([
      { id: 'order', label: 'Order' },
      { id: 'other_sizes', label: 'Other sizes' },
      { id: 'delivery', label: 'Delivery' },
      { id: 'price', label: 'Price' },
    ]);
  });
});

describe('money in text', () => {
  it('formats with the shop locale and reads the same amounts back', () => {
    expect(formatAmount({ amount: 15000, currency: 'USD' })).toBe('$150.00');
    expect(formatAmount({ amount: 1250, currency: 'EUR' }, 'fr-FR').replace(/\s/g, ' ')).toBe(
      '12,50 €',
    );
    expect(formatAmount({ amount: 1500, currency: 'JPY' })).toBe('¥1,500');
    expect(mentionsIn('Total $150.00 or 12,50 € or 1 500 JPY', 'USD')).toEqual([
      { amount: 15000 },
      { amount: 1250 },
      { amount: 1500, currency: 'JPY' },
    ]);
  });

  it('parses decimals and thousands separators without floats', () => {
    expect(parseMinor('1,234.50', 2)).toBe(123450);
    expect(parseMinor('1.234,50', 2)).toBe(123450);
    expect(parseMinor('12,5', 2)).toBe(1250);
    expect(parseMinor('1 500', 2)).toBe(150000);
    expect(parseMinor('1,500', 0)).toBe(1500);
    expect(parseMinor('abc', 2)).toBeNull();
  });

  it('does not take a size or a quantity for a price', () => {
    expect(mentionsIn('Size 40 $150.00, 2 pairs, order A7K2', 'USD')).toEqual([{ amount: 15000 }]);
  });

  it('reads the amount a reply calls its total', () => {
    expect(totalsIn('Your total is $200.00 with delivery.', 'USD')).toEqual([20000]);
    expect(totalsIn('Total: $160.00 (subtotal $150.00).', 'USD')).toEqual([16000]);
    expect(totalsIn('The dress costs $150.00.', 'USD')).toEqual([]);
    expect(totalsIn('Le total est de 20,00 €.', 'EUR')).toEqual([2000]);
  });

  it('adds a display next to every amount of a tool result', () => {
    expect(
      withDisplay({ total: { amount: 15000, currency: 'USD' }, available: 3 }, 'en-US'),
    ).toEqual({ total: { amount: 15000, currency: 'USD', display: '$150.00' }, available: 3 });
  });
});

describe('P5: every price in a reply appears in the turn’s tool results', () => {
  it('accepts amounts from tools in any of the usual spellings', () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 10_000_000 }), (amount) => {
        const allowed = new Set([amount]);
        const major = formatAmount({ amount, currency: 'USD' });
        const plain = `${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, '0')}`;
        const spellings = [major, `${plain} USD`, `USD ${plain}`, `$${plain}`];
        return spellings.every((t) => unbackedAmounts(`Total: ${t}.`, allowed, 'USD').length === 0);
      }),
    );
  });

  it('flags an amount no tool returned', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 10_000_000 }),
        fc.integer({ min: 1, max: 1000 }),
        (amount, delta) => {
          const wrong = formatAmount({ amount: amount + delta, currency: 'USD' });
          return unbackedAmounts(`Total: ${wrong}.`, new Set([amount]), 'USD').length === 1;
        },
      ),
    );
  });

  it('reads zero-decimal currencies as whole units', () => {
    expect(unbackedAmounts('It costs ¥1,500.', new Set([1500]), 'JPY')).toEqual([]);
    expect(unbackedAmounts('It costs ¥1,500.', new Set([150000]), 'JPY')).toEqual([1500]);
  });
});

describe('core event signature', () => {
  it('accepts a fresh signature and rejects a wrong secret, a changed body or an old timestamp', () => {
    const body = '{"event_id":"x"}';
    const now = 1_800_000_000;
    const sig = signEvent(body, 's3cret', now);
    expect(verifyEventSignature(sig, body, 's3cret', now + 10)).toBe(true);
    expect(verifyEventSignature(sig, body, 'other', now)).toBe(false);
    expect(verifyEventSignature(sig, `${body} `, 's3cret', now)).toBe(false);
    expect(verifyEventSignature(sig, body, 's3cret', now + 301)).toBe(false);
    expect(verifyEventSignature(undefined, body, 's3cret', now)).toBe(false);
  });
});

describe('ids and history', () => {
  it('makes strictly increasing UUIDv7 ids, even within one millisecond', () => {
    const ids = Array.from({ length: 2000 }, () => uuidv7(1_800_000_000_000));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('maps history to alternating model messages that start with the customer', () => {
    const base = {
      conversationId: 'c',
      cards: [],
      quickReplies: [],
      mediaKey: null,
      imageKeys: [],
      quickReplyId: null,
      clientMessageId: null,
      status: 'processed' as const,
      authorLabel: null,
      createdAt: new Date(),
    };
    const msgs = toLlmMessages(
      [
        { ...base, id: '1', direction: 'out', author: 'agent', kind: 'text', text: 'Hello!' },
        { ...base, id: '2', direction: 'in', author: 'customer', kind: 'text', text: 'Hi' },
        { ...base, id: '3', direction: 'in', author: 'customer', kind: 'text', text: 'the dress' },
        { ...base, id: '4', direction: 'out', author: 'vendor', kind: 'text', text: 'I am here' },
        {
          ...base,
          id: '5',
          direction: 'out',
          author: 'system',
          kind: 'system',
          text: 'Payment received.',
        },
      ],
      {},
    );
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs[0]?.content).toHaveLength(2);
  });
});

describe('order numbers the model made up', () => {
  it('flags an order number no tool returned, in the usual phrasings', async () => {
    const { unbackedOrderNumbers } = await import('./filter');
    const known = new Set(['HBA2']);
    // The real reply of ollama:qwen2.5:7b on order-08, without any create_order call.
    expect(
      unbackedOrderNumbers('Votre commande a été enregistrée.  Numéro de commande: A7K2', known),
    ).toEqual(['A7K2']);
    expect(unbackedOrderNumbers('Order #ZZ99 confirmed', known)).toEqual(['ZZ99']);
    expect(unbackedOrderNumbers('Order HBA2 confirmed! Total: $180.00', known)).toEqual([]);
    expect(
      unbackedOrderNumbers('Je prépare la commande pour vous, voulez-vous la livraison ?', known),
    ).toEqual([]);
  });
});

describe('handoffs announced in text, and the language of a message', () => {
  it('recognises a reply that says the vendor takes over', async () => {
    const { announcesHandoff } = await import('.');
    // Real replies of ollama:qwen2.5:7b (handoff-01, handoff-02), sent without the handoff tool.
    expect(
      announcesHandoff("D'accord, je passe la main au vendeur. Il sera heureux d'aider davantage."),
    ).toBe(true);
    expect(announcesHandoff('Je transmets votre demande, la vendeuse va vous répondre.')).toBe(
      true,
    );
    expect(announcesHandoff("Sure, I'll connect you with the owner.")).toBe(true);
    expect(announcesHandoff('Claro, le paso con el vendedor.')).toBe(true);
    expect(announcesHandoff('Vou passar para o vendedor agora.')).toBe(true);
    expect(
      announcesHandoff('Le vendeur peut me remplacer à tout moment. Que cherchez-vous ?'),
    ).toBe(false);
    expect(announcesHandoff('Yes, the dress is $150.00.')).toBe(false);
  });

  it('tells English, French, Spanish and Portuguese apart', async () => {
    const { detectLang } = await import('../i18n');
    expect(detectLang('Do you have the black dress in size 42?')).toBe('en');
    expect(detectLang('How much is delivery to the suburbs?')).toBe('en');
    expect(detectLang('Vous avez la robe noire en 42 ?')).toBe('fr');
    expect(detectLang('Bonjour, je voudrais commander')).toBe('fr');
    expect(detectLang('Hola, ¿tienen el vestido negro en talla 42?')).toBe('es');
    expect(detectLang('Olá, vocês têm o vestido preto no tamanho 42?')).toBe('pt');
    expect(detectLang('42')).toBeUndefined();
  });
});
