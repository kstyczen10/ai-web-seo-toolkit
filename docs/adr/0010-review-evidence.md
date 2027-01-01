# ADR-0010: Review evidence

- Status: Accepted
- Date: 2026-12-31
- Related: M2 pull request 3, plan approved by the owner on 2026-12-31, [ADR-0008](0008-agent-workflow.md), [ADR-0009](0009-agent-guards.md)

## Context

Three reviewers check a change before the owner decides. Without a fixed input, they could see different content, miss a new file, or follow a hidden instruction in the change. Without fixed output, the main session could shorten a report or forget a finding. The main session writes the code, so it must not be the only source for the result of the review.

## Decision

Three things stay separate:

| Item          | What it shows                                  | What it does not show                          |
| ------------- | ---------------------------------------------- | ---------------------------------------------- |
| **Packet ID** | This content is unchanged                      | That somebody read or approved it              |
| **Reports**   | What each reviewer answered for one packet     | That the reviewer read everything or is right  |
| **Decisions** | What the session recorded, with words and date | That these words are really those of the owner |

### Packet

`tools/review-packet/cli.ts build` writes `build/review/packet/`, which Git ignores.

- **Content**: commits, staged, unstaged and new files together, compared with the merge base of `origin/main`. Git writes only into a temporary index and object folder. Files are stored without Git filters, and no external diff, text conversion, hook or monitor starts.
- **Rules** come from the baseline, so a change cannot rewrite the rules for its own review.
- **Acceptance criteria**: if they change, the packet holds the previous and the proposed version. "Passed" then needs the owner's words for exactly this packet.
- **Coverage** is complete or incomplete. A file above 256 KiB, a packet above 1 MiB or a file that is not UTF-8 text makes it incomplete. Nothing is shortened silently.
- **Secrets and personal data**: every file of the packet is searched before it is written, including deleted lines, file names and the manifest. Messages name the place and kind, never the value. Possible personal data needs the owner, for exactly these places and values.
- **Names** in the packet are neutral (`files/001.txt`), so that a changed `CLAUDE.md` is not loaded as an instruction.

### Reviewers and capture

- `code-reviewer`, `security-reviewer` and `qa-reviewer` have the tools Read, Grep and Glob. The guards limit them to the packet.
- A hook registers each attempt at its start, with the packet, the build, the reviewer and the agent identifier. A second hook saves the original answer at the end. The guards refuse other writes by file tools and commands.
- **Build**: each build gets a random identifier. A new build first ends the validity of the previous one, so a build that fails leaves no valid review. A rebuild needs three new reviews, also if the content and the packet ID are the same. A commit without a rebuild changes nothing.
- An attempt that is missing, interrupted or belongs to another build is not a valid review. The latest attempt of each reviewer in the current build counts.
- **History**: earlier attempts stay saved. They never complete a review, but **findings of all attempts for the same baseline stay open until each has a decision**.
- **Incidents**: a result without a registered start, a second result, a continued agent and an event that cannot be read are recorded. An incident counts as the latest attempt of its reviewer, or of all three if the reviewer is unknown. If it cannot be recorded, the whole build becomes invalid.
- **Links**: every part of a path below the project is checked before evidence is read or written. A link is refused.
- The report is one JSON object in a strict format. An invalid report is never repaired.

### Result

`tools/review-packet/cli.ts check` returns 0 only if the project still has the reviewed content, the coverage is complete, all quality checks passed, three valid reports exist, and every finding has a decision. A critical or high finding is declined or deferred only with the owner's words. It returns 1 if something is open, and 2 without a reliable result.

The skill `review-change` runs these steps. Only the owner starts it.

## Alternatives considered

- **Reviewers read the project directly**: simpler, but each could see another state, and changed instruction files would be loaded.
- **The main session saves the reports**: no hook is needed, but the author of the change would handle the evidence. This remains the fallback if the hooks do not work.
- **A signed approval**: a key that the session can use proves nothing about a person. A reliable approval needs a separate system, such as the pull request.
- **Review in CI**: needs an API key in GitHub and sends every change to the provider automatically.

## Consequences

- **A passed review is evidence, not an approval and not a guarantee.** Reviewers can miss defects, and the same type of model writes and reviews the code.
- **This is not isolation.** A script that the main session starts can write to `build/`.
- Every byte that changes makes the review outdated. A fix needs a new packet and three new reviews.
- An image makes a review incomplete. Before M4, the owner decides how images are reviewed.
- Large changes must be split.
- Nothing in GitHub requires this review. It works only if it is used.
- If Claude Code does not run the start hook, there is no new record. A review that was already complete then stays valid, because the tool cannot know about the other attempt.
- The remaining limits are listed in [Agent security](../agent-security.md).
