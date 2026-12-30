# Security Policy

## Reporting a vulnerability

Please do not report security problems in public issues or pull requests.

Use GitHub's private vulnerability reporting (**Security** tab, **Report a vulnerability**) and include what is affected, steps to reproduce with harmless test data, and the impact you expect. If private reporting is not available, open an issue that only asks for a private contact channel.

Never include real credentials, client data or personal data. If a secret was exposed, revoke it first.

The project is maintained on a best-effort basis, without a guaranteed response time.

## Supported versions

Only the latest commit on `main` is supported until the first release.

## Current controls

| Risk                         | Control                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| Compromised npm package      | Exact versions, install scripts off, 7-day release age, reviewed lockfile                     |
| Known vulnerable package     | `npm run audit:deps` in CI and every week; new high and critical findings fail the job        |
| Changed CI action            | Actions pinned to full commit SHAs, read-only token                                           |
| Leaked secret                | Gitleaks scans every file version in the Git history in CI, including lockfiles               |
| Unchecked change on `main`   | Pull request and five passing checks required                                                 |
| Mistake of a coding agent    | Permission rules, guards and a pre-commit check; see [Agent security](docs/agent-security.md) |
| Accidental npm publication   | `"private": true`, checked by a test                                                          |
| Preview or demo gets indexed | `noindex` unless the `production` profile is requested by name                                |

**Limits:** a secret scan finds known patterns only, and a secret that reached GitHub must be revoked even if it is removed later. Installed packages still run code during lint, test and build. `noindex` is not access control. Confidential previews need a password at the host.

## Known findings

The current dependencies contain nine known advisories in two packages used by SVGO, two of them high. They have reviewed, time-limited exceptions: see [ADR-0007](docs/adr/0007-vulnerability-exceptions.md). Do not enable `svgoOptimizer`, and do not process untrusted SVG files or feeds.
