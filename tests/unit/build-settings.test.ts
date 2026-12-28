import { describe, expect, it } from 'vitest';
import { resolveBuildSettings } from '../../src/config/build-settings.ts';

const production = (origin?: string) =>
  resolveBuildSettings({ SITE_PROFILE: 'production', SITE_ORIGIN: origin });

describe('resolveBuildSettings', () => {
  it('uses the preview profile when nothing is set', () => {
    expect(resolveBuildSettings({})).toEqual({
      profile: 'preview',
      origin: undefined,
    });
  });

  it.each(['', 'prod', 'Production'])('rejects the profile "%s"', (value) => {
    expect(() => resolveBuildSettings({ SITE_PROFILE: value })).toThrow(
      'SITE_PROFILE must be one of',
    );
  });

  it('accepts a real https origin in production', () => {
    expect(production('https://www.firma.pl/')).toEqual({
      profile: 'production',
      origin: 'https://www.firma.pl',
    });
  });

  it.each([
    [undefined, 'is required'],
    ['firma.pl', 'not a valid URL'],
    ['http://firma.pl', 'must use https'],
    ['https://firma.pl/sklep', 'must not contain'],
    ['https://user:pass@firma.pl', 'must not contain'],
    ['https://example.com', 'must be a real domain'],
    ['https://localhost:4321', 'must be a real domain'],
    ['https://demo.example', 'must be a real domain'],
  ])('rejects the production origin %s', (origin, message) => {
    expect(() => production(origin)).toThrow(message);
  });

  it('allows a reserved origin outside production', () => {
    expect(
      resolveBuildSettings({
        SITE_PROFILE: 'demo',
        SITE_ORIGIN: 'https://demo.example',
      }).origin,
    ).toBe('https://demo.example');
  });
});
