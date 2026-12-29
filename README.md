# AI Web & SEO Toolkit

A website starter and a technical SEO audit tool for small-business websites, built with AI assistance and human approval.

**Status: milestone M2, agent workflow, in progress.** The foundation (M1) is complete: a placeholder site with two pages, build profiles and quality checks. M2 has started with rules for AI agents and templates for specifications. The audit tool and the demo website do not exist yet: see the [roadmap](docs/roadmap.md).

This project does not promise search rankings.

## Set up

You need Git and Node.js 26 (26.15.1 is tested first) or 24 (24.16 or later).

```shell
npm ci
npm run verify
```

`npm run verify` runs the format check, lint, type check, unit tests and build.

## Commands

| Purpose                                   | Command                                  |
| ----------------------------------------- | ---------------------------------------- |
| Local development                         | `npm run dev`                            |
| Build into `dist/`                        | `npm run build`                          |
| View the built site                       | `npm run preview`                        |
| Types                                     | `npm run check`                          |
| Lint                                      | `npm run lint`                           |
| Format, or check only                     | `npm run format`, `npm run format:check` |
| Unit tests                                | `npm run test:unit`                      |
| Known vulnerabilities (needs the network) | `npm run audit:deps`                     |
| All checks except `audit:deps`            | `npm run verify`                         |

## Build profiles

A build is **not indexable by default**. Set these environment variables to change that:

| Variable       | Values                                                        |
| -------------- | ------------------------------------------------------------- |
| `SITE_PROFILE` | `preview` (default), `demo` or `production`                   |
| `SITE_ORIGIN`  | For example `https://www.firma.pl`; required for `production` |

The rules for each profile are in the [indexing policy](docs/indexing-policy.md).

## Documentation

- [Requirements](docs/requirements.md) and [roadmap](docs/roadmap.md)
- [Architecture](docs/architecture.md)
- [Indexing policy](docs/indexing-policy.md)
- [Decisions](docs/adr/)
- [Rules for AI agents](AGENTS.md) and [specifications](specs/README.md)
- [References](docs/references.md)
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md)

## Licence

The original code is available under the [MIT License](LICENSE). Images, fonts and texts added later can have other licences, which will be recorded with their source.
