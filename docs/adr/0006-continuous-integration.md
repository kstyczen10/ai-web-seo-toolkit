# ADR-0006: Continuous integration

- Status: Proposed
- Date: 2026-12-28
- Related: M1

## Context

Checks must run on Windows and Linux without secrets or paid services.

## Decision

One GitHub Actions workflow with three jobs:

- `verify`: format, lint, types, unit tests and build, on Ubuntu with Node.js 26 and 24 and on Windows with Node.js 26;
- `dependency-audit`: fails on known high or critical vulnerabilities without a reviewed exception, see [ADR-0007](0007-vulnerability-exceptions.md);
- `secret-scan`: Gitleaks over the full history, from a binary checked by SHA-256.

Actions are pinned to commit SHAs, the token can only read the repository, and runner images are named by version. Package caching is off, to keep installs independent of earlier runs.

## Alternatives considered

- **`-latest` runner images**: they change without a commit.
- **A local pre-commit hook**: postponed to M2, together with the agent hooks.

## Consequences

- A newly published advisory can fail `dependency-audit` without a change in the code. The finding must be triaged, not hidden.
- Branch protection and private vulnerability reporting are GitHub settings that the owner approves separately.
