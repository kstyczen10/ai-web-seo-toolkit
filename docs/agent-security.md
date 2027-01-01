# Agent security

How this repository limits coding agents, and where the limits end. Reasons: [ADR-0009](adr/0009-agent-guards.md).

## What happens to a tool call

1. A guard refuses it, asks the owner, or has no objection.
2. The rules in `.claude/settings.json` deny, ask or allow. A refusal always wins.
3. Everything else follows the permission mode of the session.

| Refused                                                                       | The owner is asked                                               |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Force push, push to `main`, rewriting history, discarding work, skipped hooks | Commit, push to a named branch, merge, checkout, tag             |
| Merge of a pull request, approval, release, repository settings, secrets      | Create, edit or comment on a pull request; read through `gh api` |
| `npm publish`, npm settings, forced or inexact installs, unknown `npx` tools  | Install, update or remove an exact version                       |
| Deployment and network programs, other package managers, `sudo`               | Unknown programs, and every script that is not a reviewed check  |
| Reading or writing secrets, writing in `.git`, personal Claude Code settings  | Changing rules, checks, packages, CI or indexing                 |
| Unclear paths: `..` after a link, wildcards in folder names                   | Reading or changing files outside the project                    |
| Recursive deletion                                                            | Deletion of single files                                         |
| Every MCP tool that is not on the reviewed list                               | -                                                                |
| Commands, MCP tools and files outside the packet, for reviewers               | -                                                                |
| Commands, MCP tools and files, for the research agent                         | -                                                                |
| Shell syntax that the guard cannot read: loops, functions, `eval`, backticks  | -                                                                |

The tests `command-guard`, `file-guard` and `guard-boundaries` in `tests/unit/` are the complete list of examples.

### Links and files outside the project

Each path is checked twice: as written, and after following links. This applies to the file tools, to programs such as `cat`, and to redirections such as `< file`.

One place outside the project is read without a question: the folder in which Claude Code stores long tool results of the current session. Temporary folders are not an exception. Use the Git-ignored `build/` folder for temporary files.

### Reviewed checks

These run without a question from the guard, but only in this form and in the root folder:

- `npm run` with `verify`, `format:check`, `lint`, `check`, `test:unit`, `build` or `audit:deps`. Only `test:unit` accepts arguments: paths in `tests/`.
- `npx prettier --check`, `npx eslint`, `npx astro check`, `npx tsc --noEmit` and `npx vitest run`, with paths but no other options.
- `node tools/dependency-audit/cli.ts`, `node --check` and `node --version`.

`node tools/review-packet/cli.ts` is not on this list: it runs the project's checks and writes review evidence, so the owner is asked each time.

"Reviewed" describes the command. **The checks still run the current tests and source files, including those that an agent has just written.**

### Review evidence

`/review-change` builds a packet, starts three reviewers and checks the result ([ADR-0010](adr/0010-review-evidence.md)). File tools and commands cannot change `build/review/`, except for `decisions.json`. Two hooks, `SubagentStart` and `SubagentStop`, save the original reports.

- The packet ID shows unchanged content. It does not show that a person approved something.
- Whether a reviewer read a file cannot be proven. Quotes in findings are compared with the packet; the list of reviewed files is its own statement.
- Reviewers miss defects. Findings of the same type of model that wrote the code are not independent evidence in the strict sense.
- A script that the main session starts can write to `build/`, including reports and decisions. Checksums and identifiers show which files belong together, not who wrote them.
- A capture hook that does not run at all, or is stopped by its time limit, leaves no trace of its own. A first review is then missing or unfinished; an additional one after a complete review can go unnoticed.
- Links are refused when evidence is read or written. Another program can still replace a file between check and use, and hard links look like ordinary files.
- Reviewers can see more than the packet, and the path guard does not limit this. Claude Code gives them the Git status: branch, names of changed files, commit titles and the Git user name. They can also inherit context of the application, such as permission rules, connector instructions and a description of the environment with local paths. `omitClaudeMd` leaves out only the project instructions. So personal or client data does not belong in branch names, file names or commit titles.
- Names, addresses and other confidential text are not recognised as personal data. The packet goes to the AI provider; for client projects, the owner decides first whether that is allowed.
- Building a packet runs the tests and the build of the change, with all rights of the user.

## Known gaps

**Guards reduce mistakes. They are not a sandbox and do not stop a determined attacker.**

- **Code that runs**: `node script.js`, npm scripts, tests, builds and installed packages can read files, use the network and start programs. The guard sees only the command that starts them. An agent that may write and run a script can do anything the user can.
- **Reviewed checks** execute project code. An agent can write a test and run it with `npm run test:unit` without a question. A pull request is reviewed later, but the code has already run.
- **Links** that only Git Bash understands, and hard links, look like ordinary files. Recursive copying can include the target of a link inside the folder.
- **Shell parsing** is an approximation. A real shell can understand a command differently.
- **Secrets** are recognised by file name. A token in `notes.txt` is not. Copying or archiving a folder can include a secret file, and `git add` can stage one; `.gitignore` and the pre-commit check cover the last case.
- **Between check and use**, another program can replace a file or link.
- **Tools without a guard**, such as web access, follow the permission rules only.
- **Other start folders**: a session in a subfolder or another project does not load these settings.
- **Settings of the user** and command-line options can switch hooks off. The owner's computer is trusted.
- **The pre-commit check** needs a set-up clone, and a person can skip it. It uses the working copy of the lint and format settings. Gitleaks finds known patterns only. With many files it is slow: 13 to 19 seconds were measured for the whole project.
- **Prompt injection** cannot be excluded. The guards limit what it can cause.

For work with untrusted code, use a virtual machine or container without credentials.

## Set up a clone

The owner does this once. An agent may not do it.

1. Run `npm ci`, and `node --version` to check the version.
2. Start Claude Code in the root folder and trust the folder. Without trust, the allow rules are ignored. `/hooks` in a terminal session must show three `PreToolUse` hooks, one `SubagentStart` hook and one `SubagentStop` hook.
3. Download Gitleaks 8.30.1 from its [official release](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1). Compare the SHA-256 with `gitleaks_8.30.1_checksums.txt`. Put the program into `.tools/gitleaks/`, which Git ignores.
4. Activate the hook with `git config core.hooksPath .githooks`.
5. Check it: a commit on `main` must be refused.

A new Gitleaks version changes CI and `tools/pre-commit/check.ts` together; a test compares them.

## Change a rule

- Add a failing test first, then change the guard. The owner approves the change and reviews it in a pull request.
- Before an MCP tool is added to `tools/agent-guards/mcp-tools.ts`, check what it reads, changes and sends. Tools that run commands, change files, deploy or change GitHub are not added.
- If a refusal is wrong, the agent reports it. It does not try another way.

## If a guard blocks everything

**Older branches**: a branch from before the guards does not contain their files. After a switch to it, every command is refused. The owner switches back, or updates the branch, in an own terminal. Update `main` before you switch to it.

A defect in a guard also stops all commands or file access, by design. Only the owner then starts a session without hooks to repair it:

```sh
claude --settings '{"disableAllHooks": true}'
```

The permission rules still apply in that session. Run `npm run verify` before the next normal session. The hook can be switched off with `git config --unset core.hooksPath`; CI still checks the pull request.
