---
name: review-change
description: Builds a review packet for the current change, starts the three independent reviewers and collects a decision for each finding.
argument-hint: '<file with the acceptance criteria>'
disable-model-invocation: true
---

# Review the current change

Acceptance criteria file: `$ARGUMENTS`

If no file is given, ask the owner for it and stop. The skill reviews. It does not fix, commit, push or approve anything.

## 1. Build the packet

Run in the root folder:

```sh
node tools/review-packet/cli.ts build --criteria <file>
```

| Exit code | Meaning and next step                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 0         | Complete. Continue.                                                                                                             |
| 1         | No packet, incomplete coverage or a failed check. Show the reasons. Continue only if the owner wants a review that cannot pass. |
| 2         | No reliable result. Stop and report it.                                                                                         |

- Every build ends the validity of earlier reviews, also if it fails or the content is the same.
- Possible secret: stop. Name the place, never the value.
- Possible personal data: show the places. Only the owner decides. Use `--accept-personal-data` only after the owner's explicit answer for exactly these places.
- Changed acceptance criteria: show the owner the previous and the proposed version, and every requirement that became weaker or disappeared.

Do not change project files until step 3 is finished. Every change makes the review outdated.

## 2. Start the reviewers

Start `code-reviewer`, `security-reviewer` and `qa-reviewer`, each once and as a new agent, with exactly this message:

> Review the packet in build/review/packet as described in your instructions.

Add nothing: no summary, no expectation, no result of another reviewer. Wait until all three have finished. Never continue a finished reviewer, because it would no longer be independent; start a new one.

## 3. Check the result

```sh
node tools/review-packet/cli.ts check
```

The tool reads the original reports, which a hook has saved. Do not rewrite, repair or summarize a report in place of it. If it names an invalid or unfinished review, start that reviewer again and tell the owner.

## 4. Collect decisions

Show every finding of every attempt, also the ones you disagree with. Record one decision for each in `build/review/decisions.json`:

```json
{
  "version": 1,
  "findings": [
    {
      "finding": "<attempt>/<id>",
      "decision": "deferred",
      "reason": "Why.",
      "destination": "Milestone or issue, otherwise null",
      "owner": { "words": "The owner's exact words", "date": "YYYY-MM-DD" }
    }
  ],
  "criteria": null
}
```

- `fixed`: only for a finding of an earlier packet. A fix needs a new packet and three new reviews.
- `declined`: needs a reason. `deferred`: needs a reason and a destination.
- A critical or high finding is declined or deferred only by the owner. Use the owner's exact words from this conversation. Otherwise `owner` is `null`. **Never invent or infer them.**
- Changed acceptance criteria: `criteria` is `{ "packetId": "...", "words": "...", "date": "..." }`, also only with the owner's words.

Then run the check again.

## 5. Report

State the exit code, the packet ID, the coverage, every attempt including failed ones, all findings with their decisions, and what was not verified.

"Passed" means: this exact content was reviewed, and each finding has a decision. It is not an approval, and the checksums do not prove that a person agreed. The owner still decides about commit, push and pull request.
