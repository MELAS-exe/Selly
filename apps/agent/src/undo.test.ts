import { afterEach, describe, expect, it, vi } from 'vitest';
import { say, toolCall } from './engine/scripted';
import { setup } from './test-helpers';

let seq = 0;
async function assistant(s: ReturnType<typeof setup>, payload: Record<string, unknown>) {
  const res = await s.app.inject({
    method: 'POST',
    url: '/api/v1/assistant/messages',
    headers: s.vendorHeaders,
    payload: { client_message_id: `undo-test-${++seq}`, ...payload },
  });
  expect(res.statusCode).toBe(200);
  return res.json().reply as { text: string; quick_replies: { id: string; label: string }[] };
}

afterEach(() => vi.useRealTimers());

describe('« Undo » after a risky change (section 8.4)', () => {
  it('offers Undo after a price change over 30 %, and undoes it in code', async () => {
    const s = setup();
    const robe = s.core.products.find((p) => p.slug === 'black-linen-dress');
    s.llm.push(
      () => [
        toolCall('update_price', {
          product_ref: 'Black linen dress',
          price: { amount: 5000, currency: 'USD' },
        }),
      ],
      () => [say('Price changed: $50.00.')],
    );
    const reply = await assistant(s, { text: 'The linen dress is now 50' });
    expect(robe?.priceMinor).toBe(5000);
    expect(reply.quick_replies).toEqual([{ id: expect.stringMatching(/^undo:/), label: 'Undo' }]);

    const calls = s.llm.requests.length;
    const undone = await assistant(s, { quick_reply_id: reply.quick_replies[0]?.id });
    expect(undone.text).toBe('Undone: Black linen dress is back to $150.00.');
    expect(robe?.priceMinor).toBe(15000);
    expect(s.llm.requests.length).toBe(calls); // no model call for the undo

    // A second tap has nothing left to undo.
    const again = await assistant(s, { quick_reply_id: reply.quick_replies[0]?.id });
    expect(again.text).toBe('There is nothing to undo.');
  });

  it('does not offer Annuler for a small price change', async () => {
    const s = setup();
    s.llm.push(
      () => [
        toolCall('update_price', {
          product_ref: 'Black linen dress',
          price: { amount: 16000, currency: 'USD' },
        }),
      ],
      () => [say('Price changed: $160.00.')],
    );
    const reply = await assistant(s, { text: 'The linen dress is now 160' });
    expect(reply.quick_replies.map((q) => q.label)).not.toContain('Undo');
  });

  it('offers Undo after a stock set to 0, and puts the stock back', async () => {
    const s = setup();
    const v = s.core.products
      .find((p) => p.slug === 'black-linen-dress')
      ?.variants.find((x) => x.options.size === '40');
    s.llm.push(
      () => [
        toolCall('adjust_stock', {
          product_ref: 'Black linen dress',
          options: { size: '40' },
          set_to: 0,
          reason: 'adjustment',
        }),
      ],
      () => [say('No more dresses in 40.')],
    );
    const reply = await assistant(s, { text: 'No more linen dress in 40' });
    expect(v?.onHand).toBe(0);
    const undone = await assistant(s, { quick_reply_id: reply.quick_replies[0]?.id });
    expect(undone.text).toBe('Undone: Black linen dress 40 black is back to 3 in stock.');
    expect(v?.onHand).toBe(3);
  });

  it('refuses to undo after 5 minutes', async () => {
    const s = setup();
    s.llm.push(
      () => [
        toolCall('update_price', {
          product_ref: 'Black linen dress',
          price: { amount: 30000, currency: 'USD' },
        }),
      ],
      () => [say('Price changed: $300.00.')],
    );
    const reply = await assistant(s, { text: 'The linen dress is now 300' });
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ['Date'] });
    const late = await assistant(s, { quick_reply_id: reply.quick_replies[0]?.id });
    expect(late.text).toContain('5-minute window');
    expect(s.core.products.find((p) => p.slug === 'black-linen-dress')?.priceMinor).toBe(30000);
  });
});
