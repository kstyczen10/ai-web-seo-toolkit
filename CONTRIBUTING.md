# Contributing

For anything larger than a small fix, open an issue first. Report security problems as described in [SECURITY.md](SECURITY.md).

## Make a change

1. Create a branch from `main`: `feat/`, `fix/`, `docs/`, `chore/` or `ci/` plus a short name.
2. Record decisions that are hard to reverse in an [ADR](docs/adr/TEMPLATE.md).
3. Write tests that check behaviour. Never weaken a test or check to make a change pass.
4. Run `npm run verify`. Set up the [pre-commit check](docs/agent-security.md#set-up-a-clone) if you commit often.
5. Commit in English with [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), for example `fix: handle empty input`.

A person reviews and merges every pull request.

## Dependencies

Adding or updating a package needs the owner's approval. Follow the checklist in [ADR-0003](docs/adr/0003-dependency-policy.md).

## AI-assisted changes

AI assistance is welcome and must be disclosed in the pull request. You are responsible for every line. Report only checks that really ran. Agents must ask before each commit and push, and must not merge.

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).
