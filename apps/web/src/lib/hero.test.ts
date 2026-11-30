import { describe, expect, it } from 'vitest';
import { heroCopy, splitTitle } from './hero';

describe('splitTitle', () => {
  it('puts what follows the first comma, or line break, in the accent part', () => {
    expect(splitTitle('Lovely things, close to you.')).toEqual(['Lovely things,', 'close to you.']);
    expect(splitTitle('Hand-made\nin Lisbon')).toEqual(['Hand-made', 'in Lisbon']);
    expect(splitTitle('Voom')).toEqual(['Voom', '']);
    expect(splitTitle('Voom,')).toEqual(['Voom,', '']);
  });
});

describe('heroCopy', () => {
  it('uses the vendor words and the defaults for empty lines', () => {
    expect(heroCopy('Voom', null)).toEqual({
      eyebrow: 'Welcome to Voom',
      title: ['Lovely things,', 'close to you.'],
      text: 'Browse, ask Selly your questions, and pay securely by card at Voom.',
      cta: 'See the selection',
    });
    expect(
      heroCopy('Voom', { eyebrow: 'New in', title: 'Some style', text: '  ', cta: 'Shop' }),
    ).toMatchObject({ eyebrow: 'New in', title: ['Some style', ''], cta: 'Shop' });
  });

  it('has French defaults for a French shop', () => {
    expect(heroCopy('Voom', null, 'fr')).toMatchObject({
      eyebrow: 'Bienvenue chez Voom',
      title: ['Des belles choses,', 'tout près de vous.'],
      cta: 'Voir la sélection',
    });
  });
});
