import type { BuildSettings } from './build-settings.ts';

export interface IndexingTags {
  noindex: boolean;
  canonical: string | undefined;
}

/**
 * Decides the robots and canonical tags of a page: an indexable page gets a
 * canonical URL, a non-indexable page never does. See docs/indexing-policy.md.
 */
export function indexingTags(
  settings: BuildSettings,
  page: { indexable: boolean; pathname: string },
): IndexingTags {
  if (settings.profile !== 'production' || !page.indexable) {
    return { noindex: true, canonical: undefined };
  }
  if (settings.origin === undefined) {
    throw new Error('An indexable page needs a site origin');
  }
  return {
    noindex: false,
    canonical: new URL(page.pathname, settings.origin).href,
  };
}
