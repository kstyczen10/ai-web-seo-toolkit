# ADR-0008: Agent workflow

- Status: Accepted
- Date: 2026-12-29
- Related: M2 decisions D1, D6 and D7 of 2026-12-29

## Context

The toolkit is used to build websites for real businesses. This work includes research on untrusted websites, design, development, SEO and review. One agent with every right could follow a hidden instruction on a website, approve its own work or publish by mistake. Many cooperating agents would be hard to follow and too heavy for a small website.

## Decision

Four responsibilities stay separate:

| Responsibility           | Carried out by                         | Limits                                              |
| ------------------------ | -------------------------------------- | --------------------------------------------------- |
| Research                 | One research agent with web tools only | Cannot read project files, write or run commands    |
| Implementation           | Main session                           | Does not approve, merge, deploy or review itself    |
| Review                   | Code, security and QA reviewers        | Read a prepared packet; no changes, commands or web |
| Approval and publication | The owner                              | -                                                   |

- **No autonomous coordinator.** The main session follows fixed stages: brief, research, design, SEO plan, development, review, pull request. It covers the roles of architect, designer, developer, SEO specialist, performance engineer and report author.
- **Stages exchange files, not chat history.** Each stage has a defined input and output, so that a new session or a person can continue.
- **The owner approves** the brief; research, design and SEO plan together; dependencies and architecture; and each commit, push and pull request. Only the owner merges and publishes.
- **Skills start only on the owner's command.** Every skill sets `disable-model-invocation: true` and grants no additional permissions.
- **MCP tools are refused by default** and are not an alternative way to run commands, change files, deploy or change GitHub.
- **Real client data stays out of this repository.** Each client project has a private repository. Research queries contain no confidential information.
- **The process stays proportionate.** A practical run for a small fictional business measures its overhead before M2 ends. Steps without a clear benefit are removed.

M2 introduces this in five pull requests: instructions; guards; review; website workflow; acceptance. The skill for audit reviews follows in M5 and the one for client handoffs in M6, when their tools and report formats exist.

## Alternatives considered

- **One agent for everything**: simplest, but combines untrusted web content with the right to change files, and reviews its own work.
- **One agent for each role**: eight agents repeat context and need more coordination than a small website justifies.
- **An agent that starts and controls the others**: decisions would be harder to follow and approvals easier to miss.
- **Research in the main session**: saves one agent, but removes the most useful separation.

## Consequences

- Technical limits follow in [ADR-0009](0009-agent-guards.md). Until the later pull requests are merged, the other rules are instructions only.
- Instructions, permission rules and hooks reduce mistakes. They are not an isolated environment: on native Windows, Claude Code has no sandbox for commands.
- An agent can still misunderstand an instruction or miss a defect. Tests, CI and the owner's review remain necessary.
- Everything an agent reads reaches its AI provider. The owner decides for each client what may be used.
- Research results return as text and need the owner's check before use.
