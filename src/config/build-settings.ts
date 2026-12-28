export const PROFILES = ['preview', 'demo', 'production'] as const;
export type Profile = (typeof PROFILES)[number];

export interface BuildSettings {
  profile: Profile;
  /** Origin without a path, such as `https://www.firma.pl`. */
  origin: string | undefined;
}

const RESERVED_HOST =
  /(^|\.)(localhost|test|invalid|example|example\.(com|net|org))$/;

function parseOrigin(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SITE_ORIGIN is not a valid URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('SITE_ORIGIN must use https');
  }
  if (url.href !== `${url.origin}/`) {
    throw new Error(
      'SITE_ORIGIN must not contain a path, query or credentials',
    );
  }
  return url;
}

/**
 * Reads the build profile and site origin. An unset profile means `preview`, so
 * a build becomes indexable only when `production` is requested by name.
 */
export function resolveBuildSettings(
  env: Readonly<Record<string, string | undefined>>,
): BuildSettings {
  const requested = env.SITE_PROFILE ?? 'preview';
  const profile = PROFILES.find((name) => name === requested);
  if (profile === undefined) {
    throw new Error(`SITE_PROFILE must be one of: ${PROFILES.join(', ')}`);
  }

  const url = env.SITE_ORIGIN ? parseOrigin(env.SITE_ORIGIN) : undefined;
  if (profile === 'production') {
    if (url === undefined) {
      throw new Error('SITE_ORIGIN is required for the production profile');
    }
    if (RESERVED_HOST.test(url.hostname)) {
      throw new Error('SITE_ORIGIN must be a real domain in production');
    }
  }
  return { profile, origin: url?.origin };
}
