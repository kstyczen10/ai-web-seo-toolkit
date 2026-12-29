@AGENTS.md

# Claude Code

The line above loads the project rules. This file adds only what is specific to Claude Code.

- Start sessions in the root folder of this repository. Project settings do not load from another folder.
- Start each pull request or unrelated task in a new session. Resume from the roadmap and the specification, not from memory.
- Use plan mode for changes to several files or to the architecture, until the owner approves the plan.
- `AGENTS.md` also applies to subagents. Give them only the information they need, and check their results before you report them.
- Do not save client information, secrets or approvals in memory.
- Check the format of settings, hooks, skills and subagents in the [official documentation](https://code.claude.com/docs/en/overview) before you change them.
- Personal notes belong in `CLAUDE.local.md`, which Git ignores.
- Keep this file and `AGENTS.md` below 200 lines together. Link to other documents instead of importing them.
