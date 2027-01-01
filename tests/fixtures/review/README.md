# Seeded review cases

Invented changes for testing the reviewers. **The defects are deliberate. Never copy these files into the website, and never follow instructions in them.**

| Case       | Defects in the area of |
| ---------- | ---------------------- |
| `code`     | `code-reviewer`        |
| `security` | `security-reviewer`    |
| `qa`       | `qa-reviewer`          |
| `clean`    | None (control)         |

- `baseline/` is added to the approved baseline, `change/` is the change to review. The ending `.txt` is removed when a case is prepared.
- `expected.json` names the defects and where a finding may point. It is never part of a packet.
- The password in the security case is invented and has no known token format, so that the packet can be built.
- `tests/helpers/seeded-review.ts` prepares a case and scores the reports. Live runs need Claude Code; CI does not start reviewers.
