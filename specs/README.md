# Specifications

A specification describes a larger change to this toolkit before it is built. Small fixes and documentation changes do not need one.

```text
specs/NNN-short-name/
  spec.md    what and why
  plan.md    how
  tasks.md   ordered steps, and where to resume
```

`NNN` is the next free three-digit number. Copy the files from [`_template/`](_template/).

## Order and status

1. Write `spec.md`. The owner approves it.
2. Write `plan.md`. The owner approves it together with new ADRs.
3. Write `tasks.md`, then implement one task after another.

| Status     | Meaning                                                     |
| ---------- | ----------------------------------------------------------- |
| Draft      | In preparation; do not implement                            |
| Approved   | Approved by the owner; the approval section shows the words |
| Done       | Implemented and accepted                                    |
| Superseded | Replaced; name the replacement                              |

- A change to an approved document needs a new approval. Set it, and the documents that depend on it, back to Draft first.
- Only the owner approves. Never write an approval that the owner did not give.
- Requirements have the numbers `REQ-1`, `REQ-2` and so on, acceptance criteria `AC-1` and tasks `T-1`. Each requirement has at least one criterion, and tasks name the criteria they serve.
- Do not write client information here. This repository is public.
