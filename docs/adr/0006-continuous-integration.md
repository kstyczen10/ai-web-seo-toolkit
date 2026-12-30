# ADR-0006: Continuous integration

- Status: Accepted
- Date: 2026-12-28
- Related: M1, owner decisions A4 and A5 of 2026-12-28

## Context

Checks must run on Windows and Linux without secrets or paid services.

## Decision

The workflow `CI` runs on pushes to `main` and on pull requests, with three jobs:

- `verify`: format, lint, types, unit tests and build, on Ubuntu with Node.js 26 and 24 and on Windows with Node.js 26;
- `dependency-audit`: fails on known high or critical vulnerabilities without a reviewed exception, see [ADR-0007](0007-vulnerability-exceptions.md);
- `secret-scan`: two scans of the full history with Gitleaks, from a binary checked by SHA-256.

A second workflow, `Weekly dependency audit`, runs the audit every Monday, because a new advisory or an expired exception does not wait for a push. Its job has a different name from the required check `Dependency audit`.

Actions are pinned to commit SHAs, the token can only read the repository, and runner images are named by version. Package caching is off, to keep installs independent of earlier runs.

### Why two secret scans

`gitleaks git` reads the changes of each commit and names the commit of a finding. However, it skips files by name (among them `package-lock.json`, images and Office files) and by type, and it does not read changes made only in a merge commit.

`tools/secret-scan` closes these gaps:

1. It lists every Git blob that any ref or `HEAD` can reach. Identical content has one identifier and is scanned once.
2. It exports each blob under its identifier, with a neutral first line, so that no rule for names or file types applies. Paths from the repository never become file names.
3. It compares the number of bytes that Gitleaks read with the number exported.
4. Before that, it runs a control test: an invented token, committed in a `package-lock.json` and then deleted, must be found.

The exit code is 0 for no secrets, 1 for possible secrets and 2 for no reliable result, such as a shallow clone, a failed control test or skipped bytes. The log shows the rule, path, line and blob, never the value. Temporary copies are deleted after every result.

This scan ignores `gitleaks:allow` comments and `.gitleaksignore`. A false positive therefore needs a reviewed change of the tool.

### Protection of `main`

The five checks of `CI` are required, also for administrators, and the branch must be up to date. Changing a job name, Node.js version or runner image in the matrix changes the name of a check. The protection rules must then be changed too, with the owner's approval.

## Alternatives considered

- **`-latest` runner images**: they change without a commit.
- **A local pre-commit hook**: postponed to M2, together with the agent hooks; now in [ADR-0009](0009-agent-guards.md).
- **An own Gitleaks configuration without the skip list**: it would have to repeat all default rules or lose their updates, and binary types would still be skipped.

## Consequences

- A newly published advisory can fail `dependency-audit` without a change in the code. The finding must be triaged, not hidden.
- A red weekly run blocks nothing by itself. GitHub notifies the person who last changed its schedule, depending on their notification settings.
- GitHub can delay scheduled runs, and it switches them off in public repositories after 60 days without activity.
- Secrets inside compressed or encrypted files, in UTF-16 text, or in commit and tag messages are not found.
