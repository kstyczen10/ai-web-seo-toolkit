# ADR-0004: Indexing and canonical policy

- Status: Accepted
- Date: 2026-12-28
- Related: M0 decisions D7 and D8, owner requirements of 2026-12-28

## Context

A rule such as "every page needs a canonical" contradicts pages that must not be indexed: previews, the fictional demo and the 404 page.

## Decision

Production, demo, preview and 404 pages have separate rules, defined in [the indexing policy](../indexing-policy.md). Only indexable production pages have a canonical URL. A build uses the `preview` profile unless another one is requested, and every page must state whether it is indexable.

The demo does not publish `LocalBusiness` data, because its business is fictional.

## Alternatives considered

- **Canonical on every page**: sends mixed signals together with `noindex`.
- **Demo canonical pointing to production**: there is no equivalent production site.
- **Blocking previews in `robots.txt`**: crawlers then never see `noindex`.

## Consequences

- Forgetting the profile gives a site that is not indexed. That is the safer mistake, but the deployment checklist (M8) must verify the production profile.
