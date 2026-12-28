# ADR-0005: Audit parsers and exit codes

- Status: Accepted
- Date: 2026-12-28
- Related: M0 decisions D5 and D6, owner requirements of 2026-12-28; implementation in M5

## Context

The audit reads untrusted HTML and XML, and CI must be able to rely on its exit code. Node.js itself exits with 1 after an uncaught error, which would look like "blocking findings".

## Decision

Use `parse5` for HTML and `saxes` for XML, the latter behind a small adapter.

| Code | Meaning                                                                                             |
| ---- | --------------------------------------------------------------------------------------------------- |
| 0    | Every blocking rule ran and passed, or was not applicable                                           |
| 1    | The audit completed and found at least one blocking failure                                         |
| 2    | Invalid configuration or input, unexpected application error, or a blocking rule that could not run |

If failures and errors occur together, the code is 2 and the report still lists the failures.

**What cannot be guaranteed.** The CLI can map errors inside the application to 2, including uncaught exceptions and rejected promises. It cannot always intercept an external end of the process: a forced kill (`SIGKILL`, Windows Task Manager), an out-of-memory abort, a CI timeout or a power failure. The code is then set by the operating system or the CI service and can be any value.

Therefore:

- callers treat **every code other than 0 as not passed**, and only 1 as a completed audit with findings;
- a report is written to a temporary file and renamed when complete, and it contains a completion marker, so a partial report is not mistaken for a result.

## Alternatives considered

- **`cheerio`**: brings an HTTP client into a tool that must stay offline.
- **`fast-xml-parser`**: maintained, but with many past advisories for hostile input.

## Consequences

- `saxes` has had no release since 2021. The adapter keeps it replaceable.
- Tests must cover uncaught errors, rejected promises and a killed process.
