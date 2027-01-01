# Architecture

Two parts share one repository and are tested separately:

- **Starter** (`src/`): an Astro site that builds to static files in `dist/`.
- **Audit CLI** (`tools/audit/`, planned for M5): reads a finished build and reports findings. It does not import the starter.

## What exists now

| Path                             | Purpose                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| `src/config/build-settings.ts`   | Validates the profile and the site origin                                                     |
| `src/config/indexing.ts`         | Decides `noindex` and canonical for a page                                                    |
| `src/config/current.ts`          | Settings of the running build, from environment variables                                     |
| `src/layouts/BaseLayout.astro`   | Document head and page frame; each page must state `indexable`                                |
| `src/pages/`                     | Placeholder home page and 404 page                                                            |
| `tooling.env`                    | Turns off Astro telemetry in the npm scripts; no secrets                                      |
| `tools/dependency-audit/`        | Applies reviewed exceptions to `npm audit` ([ADR-0007](adr/0007-vulnerability-exceptions.md)) |
| `tools/secret-scan/`             | Scans every file version in the Git history ([ADR-0006](adr/0006-continuous-integration.md))  |
| `tools/agent-guards/`            | Checks each tool call of Claude Code ([ADR-0009](adr/0009-agent-guards.md))                   |
| `tools/pre-commit/`              | Checks the staged content; started by `.githooks/pre-commit`                                  |
| `tools/review-packet/`           | Builds review packets and checks reports ([ADR-0010](adr/0010-review-evidence.md))            |
| `.claude/agents/`                | Three reviewers that read only the packet                                                     |
| `.claude/skills/`                | Processes that the owner starts, such as `/review-change`                                     |
| `.claude/settings.json`          | Permission rules, and the connection of the guards and of the review hooks                    |
| `security/audit-exceptions.json` | The exceptions, with expiry dates                                                             |

An invalid profile or origin stops the build.

## Planned audit rule categories

Each rule belongs to one category, so that a report does not present an accessibility problem as a ranking factor.

| Category        | Examples                                                            |
| --------------- | ------------------------------------------------------------------- |
| Technical SEO   | Titles, canonical, robots, sitemap, structured data, internal links |
| Accessibility   | Page language, heading structure, image alternatives                |
| Content quality | Descriptive headings, text in the declared language, duplicate text |
| Social          | Open Graph data                                                     |

**Heading structure and language are primarily accessibility and content-quality checks.** Google states that heading order does not matter for Search and that it does not use the `lang` attribute to detect the language ([references](references.md)). A missing `lang` attribute blocks because of accessibility. Skipped heading levels and unclear headings are warnings, and a person judges their meaning.
