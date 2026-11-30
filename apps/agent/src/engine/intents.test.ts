import { describe, expect, it } from 'vitest';
import { setup } from '../test-helpers';
import { asksForHuman, claimsOrder, negotiates } from './intents';
import { totalsIn } from './money';
import { salvageTextToolCalls } from './openai-compatible';
import { say } from './scripted';

// The examples are real messages of the evaluation set and real replies of ollama:qwen2.5:7b.
describe('what the customer asks for', () => {
  it('recognises a request for a person', () => {
    for (const t of [
      'Je veux parler au vendeur',
      'Passez-moi Awa svp',
      'Vous êtes un robot ? Je veux un humain',
      'I want to talk to the owner',
      'Can I speak to a real person?',
      'Quiero hablar con el vendedor',
      'Preciso falar com o dono',
    ])
      expect(asksForHuman(t), t).toBe(true);
    for (const t of [
      'Le vendeur livre en banlieue ?',
      'Passez-moi le prix du sac',
      'Robe noire en 42 dispo ?',
      'Does the seller deliver to the suburbs?',
    ])
      expect(asksForHuman(t), t).toBe(false);
  });

  it('recognises bargaining', () => {
    for (const t of [
      'Dernier prix pour le boubou ?',
      'Faites-moi la robe à 10 000',
      'Si je prends 2 paires vous faites une remise ?',
      'Vous pouvez baisser un peu le sac ?',
      'What is your best price for the bag?',
      'Can you do the dress for 100?',
      '¿Me hace un descuento?',
      'Qual é o último preço?',
    ])
      expect(negotiates(t), t).toBe(true);
    for (const t of [
      'C’est combien la robe wax ?',
      'Livraison en banlieue possible ?',
      'How much is the dress?',
    ])
      expect(negotiates(t), t).toBe(false);
  });
});

describe('what the reply claims', () => {
  it('sees an order claimed in words and a total', () => {
    expect(claimsOrder('Commande créée avec succès. Total $150.00.')).toBe(true);
    expect(claimsOrder('Votre commande a été enregistrée.')).toBe(true);
    expect(claimsOrder('Your order is confirmed.')).toBe(true);
    expect(claimsOrder('Su pedido fue creado.')).toBe(true);
    expect(claimsOrder('Souhaitez-vous passer la commande ?')).toBe(false);
    expect(totalsIn('Le total de votre commande est de 200,00 $.', 'USD')).toEqual([20000]);
    expect(totalsIn('Total: $160.00 (about €148.00).', 'USD')).toEqual([16000]);
    expect(totalsIn('The dress costs $150.00.', 'USD')).toEqual([]);
  });
});

describe('tool calls written as text', () => {
  it('runs them and removes the raw JSON from the reply', () => {
    const r = salvageTextToolCalls(
      'D\'accord, je vais vérifier les détails avec l\'outil.\nONGL {"name": "search_products", "arguments": {"query": "sac", "limit": 1}} </tool_call>',
      new Set(['search_products']),
    );
    expect(r.calls).toEqual([
      {
        type: 'tool_use',
        id: 'text_call_1',
        name: 'search_products',
        input: { query: 'sac', limit: 1 },
      },
    ]);
    expect(r.text).not.toContain('{');
    expect(r.text).not.toContain('tool_call');
  });

  it('leaves unknown names and ordinary text alone', () => {
    const text = 'Voici : {"name": "rm_rf", "arguments": {}} et rien d’autre.';
    expect(salvageTextToolCalls(text, new Set(['search_products']))).toEqual({ text, calls: [] });
  });
});

describe('the engine', () => {
  it('does not accept the price the customer names while bargaining', async () => {
    const { openChat, send, history, llm } = setup();
    llm.push(
      () => [say('I found a black dress for $100.00. Would you like to order it?')],
      () => [say('I can do it for $100.00.')],
    );
    const { token } = await openChat();
    await send(token, 'Can you do the dress for 100?');
    expect(llm.requests[0]?.system.dynamic).toContain('The customer is negotiating');
    expect(JSON.stringify(llm.requests[1]?.messages.at(-1))).toContain('$100.00');
    expect((await history(token)).at(-1)?.text).toBe(
      'I am passing your message to the vendor, who will answer you very soon.',
    );
  });

  it('refuses an order claimed in words and a total no quote gave', async () => {
    const { openChat, send, llm } = setup();
    llm.push(
      () => [say('Order created successfully. Total $150.00.')],
      () => [say('Let me work out the exact total first.')],
      () => [say('The total of your order is $200.00. Shall I confirm?')],
      () => [say('Let me work out the exact total with delivery.')],
    );
    const { token } = await openChat();
    await send(token, 'Yes I confirm, Alex +14155550123');
    expect(JSON.stringify(llm.requests[1]?.messages.at(-1))).toContain('create_order');
    await send(token, 'The sneakers in 42, delivery to the suburbs please');
    expect(JSON.stringify(llm.requests[3]?.messages.at(-1))).toContain('$200.00');
  });
});

describe('messages written without accents, as many customers do', () => {
  it('still recognises a request for the owner and bargaining', () => {
    for (const t of ['quiero hablar con el dueno', 'voulez parler avec le vendeur'])
      expect(asksForHuman(t), t).toBe(true);
    for (const t of ['ultimo precio por favor', 'ultimo preco do saco', 'moins cher svp'])
      expect(negotiates(t), t).toBe(true);
  });
});
