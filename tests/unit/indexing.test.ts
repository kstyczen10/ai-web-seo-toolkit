import { describe, expect, it } from 'vitest';
import { indexingTags } from '../../src/config/indexing.ts';

const origin = 'https://www.firma.pl';
const NOINDEX = { noindex: true, canonical: undefined };

describe('indexingTags', () => {
  it('gives an indexable production page an absolute canonical URL', () => {
    expect(
      indexingTags(
        { profile: 'production', origin },
        { indexable: true, pathname: '/uslugi/' },
      ),
    ).toEqual({ noindex: false, canonical: 'https://www.firma.pl/uslugi/' });
  });

  it('gives a non-indexable production page, such as 404, no canonical', () => {
    expect(
      indexingTags(
        { profile: 'production', origin },
        { indexable: false, pathname: '/404/' },
      ),
    ).toEqual(NOINDEX);
  });

  it.each(['preview', 'demo'] as const)(
    'keeps every page of the %s profile out of the index',
    (profile) => {
      for (const indexable of [true, false]) {
        expect(
          indexingTags({ profile, origin }, { indexable, pathname: '/' }),
        ).toEqual(NOINDEX);
      }
    },
  );

  it('fails instead of guessing when the origin is missing', () => {
    expect(() =>
      indexingTags(
        { profile: 'production', origin: undefined },
        { indexable: true, pathname: '/' },
      ),
    ).toThrow('needs a site origin');
  });
});
