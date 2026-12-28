# ADR-0002: Node.js and TypeScript versions

- Status: Accepted
- Date: 2026-12-28
- Related: M0 decisions D2 and D3

## Context

Node.js 26 is the active LTS line and Node.js 24 is in maintenance. TypeScript 7 is the latest version, but `@astrojs/check` 0.9.12 accepts only 5 and 6, and `typescript-eslint` 8.77.0 only versions below 6.1.

## Decision

- Node.js 26 is the primary version. CI also tests 24.
- TypeScript is pinned to 6.0.3.
- Node.js runs TypeScript tools directly, so only erasable syntax is allowed (no enums or parameter properties). The compiler enforces this.

## Alternatives considered

- **Only Node.js 24**: already in maintenance.
- **TypeScript 7**: outside the supported range of both tools.

## Consequences

- Dependabot ignores TypeScript 6.1 and later. Remove that rule when both tools accept 7.
- CI versions of Node.js are exact and must be raised by hand.
