# ADR-0009: Agent guards and pre-commit check

- Status: Accepted
- Date: 2026-12-30
- Related: M2 plan with the owner's refinements of 2026-12-29, the owner's review of 2026-12-30, [ADR-0008](0008-agent-workflow.md)

## Context

`AGENTS.md` only describes rules. An agent can misunderstand them, or follow a hidden instruction in a file or website. Some mistakes cannot be undone, for example a published package or a leaked secret. On native Windows, Claude Code has no sandbox for commands.

## Decision

Four layers, each with a different weakness:

| Layer                     | Where                                      | Applies to                     |
| ------------------------- | ------------------------------------------ | ------------------------------ |
| Permission rules          | `.claude/settings.json`                    | Claude Code in this project    |
| Guards for each tool call | `tools/agent-guards/`                      | Claude Code in this project    |
| Check of staged content   | `tools/pre-commit/`, `.githooks/`          | Every commit on a set-up clone |
| CI and branch protection  | [ADR-0006](0006-continuous-integration.md) | Everything that reaches `main` |

### Guards

Three `PreToolUse` hooks check commands, file access and MCP calls. A guard refuses a call, asks the owner, or leaves the decision to the permission rules. **It never approves a call.**

- **Every failure blocks.** Invalid input, an internal error, a missing file, a crash or a timeout stops the call (exit code 2 and `"onFailure": "block"`).
- **Commands** are read by a small parser for Bash and PowerShell. It refuses syntax that it does not support, instead of guessing. Unknown programs need the owner; unknown subcommands of Git, GitHub CLI and npm are refused.
- **Files**: file tools, commands and redirections use the same rules for the path as written and for its real target. Secrets are refused everywhere. Files outside the project need the owner, for reading too; the only exception is reading the stored tool results of the current session. Files with rules, checks, packages or indexing need the owner before a change.
- **Code**: only the reviewed quality checks run without a question, in their exact form and from the root folder. Every other script, option or start folder needs the owner.
- **Restricted agents**: reviewers read only the review packet, and only if no part of its path is a link. Reviewers and the research agent get no commands and no MCP tools.
- **MCP** is refused by default. Four named tools of the desktop app are accepted; they show or read its state only. The origin of the server is checked, not just its name.
- **Unclear cases** are refused or need the owner, for example files after `cd`, wildcards in folder names, or `..` after a link. A simple rule that asks too often is preferred to a more complex parser.

The guards are TypeScript without packages, like the other tools, and have table-driven tests.

### Pre-commit check

It checks the content that will be committed, not the working files: branch, forbidden files, links, formatting, lint rules and secrets. It uses the same Gitleaks version, control test and byte count as CI. Without a reliable result, the commit stops. Types, tests and build stay in `npm run verify` and CI, because they need the whole project and more time.

The owner sets up the hook path and the Gitleaks binary for each clone. An agent does not change Git settings or download programs.

## Alternatives considered

- **Permission rules only**: they compare text, so another spelling or option order can avoid them.
- **Search for forbidden text in commands**: misses quoting tricks and refuses harmless text such as commit messages.
- **A complete shell parser from npm**: a new dependency in the most sensitive place, and it would still not show what a program does.
- **The Python guards of an earlier project**: they would add a second language, and they do not cover npm, deployment or MCP.
- **Lint and format only in CI**: finds problems later. Secrets must be found before a push.

## Consequences

- **This is not isolation.** A script, package or test can do everything that the user can do. The known gaps are listed in [Agent security](../agent-security.md).
- Harmless commands are sometimes refused, for example loops. The agent then uses simple commands or a script file.
- The owner is asked more often, for example before a new script runs. The agent uses full paths from the root folder and the Read and Grep tools.
- Each guarded call takes about 0.1 seconds longer.
- The pre-commit check can take more than 10 seconds for many files. It is not shortened at the cost of security.
- Claude Code 2.1.295 or later is required: older versions do not know `onFailure`.
- Guards apply only to sessions that start in the root folder of the project. Other agents have only the pre-commit check and CI.
- A new clone has no pre-commit check until the owner sets it up. Git also skips a hook whose file is missing. CI remains the reliable control.
