# Indexing policy

How each kind of page handles `noindex`, canonical URL and sitemap. The starter follows these rules, and the audit (M5) will check them.

**Principle:** an indexable page has exactly one canonical URL. A page that must not be indexed has none, so the two signals never contradict each other.

## Rules by page type

| Page                            | `noindex`      | Canonical              | Sitemap    |
| ------------------------------- | -------------- | ---------------------- | ---------- |
| Production, indexable           | Must be absent | Exactly one, see below | Listed     |
| Production, excluded on purpose | Required       | Must be absent         | Not listed |
| Demo, every page                | Required       | Must be absent         | No sitemap |
| Preview, every page             | Required       | Must be absent         | No sitemap |
| 404, in every profile           | Required       | Must be absent         | Not listed |

The 404 rule comes first: a 404 page follows it in every profile. The public demo stays `noindex` permanently, because its business is fictional.

## Canonical of an indexable production page

It must:

1. be an absolute `https` URL on the configured origin, without a fragment;
2. appear once;
3. point to a page that exists in the build, is indexable and has itself as canonical;
4. agree with the sitemap, which lists only canonical URLs.

It normally points to the page itself. Pointing to another page is allowed only for a declared duplicate, which is then not listed in the sitemap.

## Planned audit results

| Situation                                                     | Result         |
| ------------------------------------------------------------- | -------------- |
| Indexable production page without a valid canonical           | FAIL           |
| Non-indexable page without a canonical                        | NOT APPLICABLE |
| Non-indexable page with a canonical to itself                 | WARN           |
| Non-indexable page with a canonical to another page or origin | FAIL           |
| Preview, demo or 404 page without `noindex`                   | FAIL           |
| Any `noindex` page blocked in `robots.txt`                    | FAIL           |

A missing canonical is therefore never reported for a preview, demo or 404 page.

## Limits

- `noindex` works only if crawlers can fetch the page, so `robots.txt` allows crawling in every profile.
- `robots.txt` counts only at the root of a host.
- `noindex` is not access control.
- The audit reads files. It cannot prove HTTP status codes, response headers or what a search engine does.

## State of implementation

Done in M1: profiles, `noindex`, canonical to the page itself, and tests for these rules. Planned for M4: sitemap, base path, demo label and `robots.txt` sitemap line. Planned for M5: the audit rules and declared duplicates.
