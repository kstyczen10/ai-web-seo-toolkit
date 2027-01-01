/**
 * Combines packet, reports and decisions into one result.
 *
 * Three things stay separate: the packet ID shows unchanged content, reports are
 * evidence of a review, and decisions.json records what the owner is said to
 * have decided. None of them proves that a person approved something.
 */
import { existsSync, readFileSync } from 'node:fs';
import { REVIEWERS } from '../agent-guards/hook.ts';
import type { Attempt } from './attempts.ts';
import { readAttempts } from './attempts.ts';
import type { Packet } from './packet.ts';
import { evidencePath, readBuildId, readPacket } from './packet.ts';
import type { Finding, Report } from './report.ts';
import {
  compareReport,
  isBlocking,
  parseReport,
  readChoice,
  readList,
  readObject,
  ReportError,
  readText,
} from './report.ts';
import { Repository, ReviewError, takeSnapshot } from './snapshot.ts';

export const DECISIONS = 'decisions.json';

interface OwnerWords {
  words: string;
  date: string;
}
interface FindingDecision {
  finding: string;
  decision: 'fixed' | 'declined' | 'deferred';
  reason: string;
  destination: string | null;
  owner: OwnerWords | null;
}
interface Decisions {
  findings: Map<string, FindingDecision>;
  /** Statement on changed acceptance criteria, for one packet only. */
  criteria: (OwnerWords & { packetId: string }) | null;
}

export interface OpenFinding extends Finding {
  /** "<attempt>/<finding id>", as used in decisions.json. */
  key: string;
  reviewer: string;
  /** The finding is about exactly the content of the current packet. */
  isCurrent: boolean;
}

export interface CheckOutcome {
  /** 0 passed, 1 not passed, 2 no reliable result. */
  code: 0 | 1 | 2;
  packetId: string | undefined;
  problems: string[];
  notes: string[];
  findings: OpenFinding[];
}

function readOwner(fields: Record<string, unknown>): OwnerWords {
  const words = readText(fields.words, 'decision: words of the owner');
  const date = readText(fields.date, 'decision: date', 10);
  const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN;
  // One day of tolerance for time zones.
  if (Number.isNaN(time) || time > Date.now() + 86_400_000) {
    throw new ReportError('decision: the date is invalid');
  }
  return { words, date };
}

function parseDecisions(text: string): Decisions {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ReportError(`${DECISIONS} is not valid JSON`);
  }
  const file = readObject(value, DECISIONS, [
    'version',
    'findings',
    'criteria',
  ]);
  if (file.version !== 1) throw new ReportError('unknown version of decisions');
  const findings = new Map<string, FindingDecision>();
  for (const entry of readList(file.findings, 'decisions')) {
    const fields = readObject(entry, 'decision', [
      ...['finding', 'decision', 'reason', 'destination', 'owner'],
    ]);
    const decision: FindingDecision = {
      finding: readText(fields.finding, 'decision: finding'),
      decision: readChoice(fields.decision, 'decision: decision', [
        ...(['fixed', 'declined', 'deferred'] as const),
      ]),
      reason: readText(fields.reason, 'decision: reason'),
      destination:
        fields.destination === null
          ? null
          : readText(fields.destination, 'decision: destination'),
      owner:
        fields.owner === null
          ? null
          : readOwner(
              readObject(fields.owner, 'decision: owner', ['words', 'date']),
            ),
    };
    if (findings.has(decision.finding)) {
      throw new ReportError('two decisions name the same finding');
    }
    findings.set(decision.finding, decision);
  }
  if (file.criteria === null) return { findings, criteria: null };
  const criteria = readObject(file.criteria, 'decision: criteria', [
    ...['packetId', 'words', 'date'],
  ]);
  const packetId = readText(criteria.packetId, 'decision: packetId', 64);
  return { findings, criteria: { packetId, ...readOwner(criteria) } };
}

function readDecisions(project: string): Decisions {
  const path = evidencePath(project, DECISIONS);
  if (!existsSync(path)) return { findings: new Map(), criteria: null };
  return parseDecisions(readFileSync(path, 'utf8'));
}

/** Why a decision does not settle its finding, or undefined if it does. */
function objection(
  finding: OpenFinding,
  decision: FindingDecision | undefined,
): string | undefined {
  if (!decision) return 'needs a decision';
  if (decision.decision === 'fixed') {
    return finding.isCurrent
      ? 'is marked as fixed, but the reviewed content is unchanged; build a new packet and review again'
      : undefined;
  }
  if (decision.decision === 'deferred' && decision.destination === null) {
    return 'is deferred without a destination';
  }
  return isBlocking(finding) && decision.owner === null
    ? "is critical or high and needs the owner's own words"
    : undefined;
}

interface Evaluation {
  unreliable: string[];
  notes: string[];
  findings: OpenFinding[];
  incomplete: string[];
}

/**
 * Only attempts of the current build decide whether the review is complete. A
 * rebuild with the same content needs new reviews. Earlier attempts are history:
 * they add findings, but never a valid review.
 */
function evaluateAttempts(
  attempts: Attempt[],
  packet: Packet,
  buildId: string,
): Evaluation {
  const result: Evaluation = {
    ...{ unreliable: [], notes: [], findings: [], incomplete: [] },
  };
  for (const reviewer of REVIEWERS) {
    let missing: string | undefined = 'has no review of the current packet';
    let latestReport: Report | undefined;
    for (const attempt of attempts) {
      if (attempt.reviewer !== null && attempt.reviewer !== reviewer) continue;
      const isCurrent = attempt.packetId === packet.id;
      const isCurrentBuild = attempt.buildId === buildId;
      let report: Report | undefined;
      let problem = attempt.problem;
      try {
        const parsed = parseReport(attempt.message ?? '');
        if (isCurrent && problem === undefined) {
          const { attempt: name } = attempt;
          compareReport(parsed, packet, { reviewer, attempt: name });
        }
        report = parsed;
      } catch (error) {
        if (!(error instanceof ReportError)) throw error;
        problem ??= error.message;
      }
      // Findings count even if the attempt itself is not a valid review.
      for (const finding of report?.findings ?? []) {
        const key = `${attempt.attempt}/${finding.id}`;
        result.findings.push({ ...finding, key, reviewer, isCurrent });
      }
      if (problem !== undefined) {
        const which = isCurrentBuild ? 'the current' : 'an earlier';
        result.notes.push(
          `${reviewer}, attempt ${attempt.attempt} for ${which} build is not valid: ${problem}`,
        );
      }
      if (isCurrentBuild) {
        latestReport = problem === undefined ? report : undefined;
        missing = `has no valid latest review: ${problem ?? 'no report'}`;
      }
    }
    if (!latestReport) result.unreliable.push(`${reviewer} ${missing}`);
    else if (latestReport.notReviewed.length > 0) {
      result.incomplete.push(`${reviewer} did not review every file`);
    }
  }
  return result;
}

/** `source` holds the reviewed change, if it is not the project itself. */
export function checkReview(project: string, source = project): CheckOutcome {
  const problems: string[] = [];
  const outcome: CheckOutcome = {
    ...{ code: 2, packetId: undefined, problems, notes: [], findings: [] },
  };
  try {
    const buildId = readBuildId(project);
    const packet = readPacket(project);
    outcome.packetId = packet.id;
    const { manifest, checks } = packet;

    const repository = new Repository(source);
    try {
      const { base, tree } = takeSnapshot(repository);
      if (base !== manifest.base || tree !== manifest.tree) {
        problems.push('the project differs from the reviewed content');
        return outcome;
      }
    } finally {
      repository.close();
    }

    const attempts = readAttempts(project).filter(
      ({ base }) => base === null || base === manifest.base,
    );
    const { unreliable, notes, findings, incomplete } = evaluateAttempts(
      attempts,
      packet,
      buildId,
    );
    outcome.notes = notes;
    outcome.findings = findings;
    const decisions = readDecisions(project);
    if (readBuildId(project) !== buildId) {
      throw new ReviewError('the packet was replaced during the check');
    }
    if (unreliable.length > 0) {
      problems.push(...unreliable);
      return outcome;
    }

    outcome.code = 1;
    problems.push(...incomplete);
    if (manifest.coverage !== 'complete') {
      problems.push(...manifest.gaps.map((gap) => `not covered: ${gap}`));
      problems.push('the coverage is incomplete');
    }
    if (checks.length === 0) problems.push('no automatic check was run');
    for (const { name, passed } of checks) {
      if (passed !== true) problems.push(`the check ${name} failed`);
    }
    const isCriteriaChange = manifest.criteria.some(
      ({ state }) => state !== 'unchanged',
    );
    if (isCriteriaChange && decisions.criteria?.packetId !== packet.id) {
      problems.push(
        "the acceptance criteria changed; decisions.json needs the owner's own words for this packet",
      );
    }
    for (const finding of findings) {
      const decision = decisions.findings.get(finding.key);
      const reason = objection(finding, decision);
      if (reason) {
        problems.push(
          `finding ${finding.key} (${finding.reviewer}, ${finding.severity}) ${reason}`,
        );
      }
    }
    const keys = new Set(findings.map(({ key }) => key));
    if ([...decisions.findings.keys()].some((key) => !keys.has(key))) {
      problems.push('a decision names an unknown finding');
    }
    if (problems.length === 0) outcome.code = 0;
    return outcome;
  } catch (error) {
    outcome.code = 2;
    const isKnown =
      error instanceof ReviewError || error instanceof ReportError;
    problems.push(isKnown ? error.message : 'unexpected internal error');
    return outcome;
  }
}
