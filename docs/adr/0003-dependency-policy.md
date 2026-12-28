# ADR-0003: Dependency policy

- Status: Accepted
- Date: 2026-12-28
- Related: M0 decision D4, owner requirements of 2026-12-28

## Context

npm packages run code on developer machines and in CI. Compromised releases are often found within days.

## Decision

- Direct dependencies have exact versions, and installs use `npm ci` once a lockfile exists.
- `.npmrc` turns off install scripts, refuses versions younger than 7 days and enforces engine ranges.
- `package.json` has `"private": true`. A test checks this.
- The owner approves every installation. Before each one, recheck and present:
  1. exact versions and commands;
  2. engine and peer compatibility;
  3. release age;
  4. security advisories.
- After the lockfile is created or changed, review the **transitive** packages: advisories, licences, install scripts, sources other than the npm registry, and duplicate major versions.

## Alternatives considered

- **Version ranges**: a new release could enter without review.
- **An allowlist for install scripts**: add it only if a package needs a script.

## Consequences

- A security fix younger than 7 days needs an explicit, approved exception.
- npm also skips `pre` and `post` scripts of this project, so the npm scripts do not use them.
- Installed packages still run code during lint, test and build.
- Known vulnerabilities without a fix follow [ADR-0007](0007-vulnerability-exceptions.md).
