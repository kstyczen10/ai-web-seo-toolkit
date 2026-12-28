# ADR-0001: Static site with Astro

- Status: Accepted
- Date: 2026-12-28
- Related: M0 decision D1

## Context

The starter serves small marketing websites. It needs fast plain HTML, simple hosting and a finished build that an offline tool can audit.

## Decision

Use Astro 7 with static output. Pages end with a slash and are written as folders with an `index.html`.

## Alternatives considered

- **Next.js static export**: does not support redirects, headers or default image optimization in this mode.
- **WordPress**: better when a client edits content alone, but needs PHP, a database and continuous updates.

## Consequences

- Any static host can serve the site.
- Clients have no editing panel. The client brief (M6) must ask whether they need one.
