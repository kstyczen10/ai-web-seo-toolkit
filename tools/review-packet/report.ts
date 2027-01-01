/**
 * Format of a review report, and its comparison with the packet. A report comes
 * from a language model, so nothing in it is trusted and nothing is repaired.
 */
import type { Packet } from './packet.ts';

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
const VERIFICATIONS = ['verified', 'assumed', 'not-verified'] as const;
const VERDICTS = [
  'blocking-findings',
  'incomplete',
  'no-blocking-findings',
] as const;
const MAX_REPORT_CHARACTERS = 200_000;

export interface Finding {
  id: string;
  severity: (typeof SEVERITIES)[number];
  category: string;
  path: string;
  /** Null if the problem has no line, for example a missing test. */
  line: number | null;
  /** A quote from the packet, or a description of what is missing. */
  evidence: { kind: 'quote' | 'missing'; text: string };
  recommendation: string;
  verification: (typeof VERIFICATIONS)[number];
}

export interface Report {
  version: 1;
  packetId: string;
  reviewer: string;
  attempt: string;
  reviewed: string[];
  notReviewed: { path: string; reason: string }[];
  findings: Finding[];
  verdict: (typeof VERDICTS)[number];
}

/** The report cannot be used. The message contains no text of the report. */
export class ReportError extends Error {}

export const isBlocking = ({ severity }: Finding) =>
  severity === 'critical' || severity === 'high';

type Fields = Record<string, unknown>;

export function readObject(
  value: unknown,
  name: string,
  keys: readonly string[],
): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ReportError(`${name} is not an object`);
  }
  const fields = value as Fields;
  const missing = keys.find((key) => !Object.hasOwn(fields, key));
  if (missing) throw new ReportError(`${name}: ${missing} is missing`);
  if (Object.keys(fields).length !== keys.length) {
    throw new ReportError(`${name} has an unknown field`);
  }
  return fields;
}

export function readText(value: unknown, name: string, max = 4000): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new ReportError(`${name} is not a valid text`);
  }
  return value;
}

export function readChoice<T extends string>(
  value: unknown,
  name: string,
  choices: readonly T[],
): T {
  if (!choices.includes(value as T)) {
    throw new ReportError(`${name} has an unknown value`);
  }
  return value as T;
}

export function readList(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new ReportError(`${name} is not a list`);
  return value;
}

function readFinding(value: unknown): Finding {
  const fields = readObject(value, 'finding', [
    ...['id', 'severity', 'category', 'path', 'line'],
    ...['evidence', 'recommendation', 'verification'],
  ]);
  const evidence = readObject(fields.evidence, 'evidence', ['kind', 'text']);
  const { line } = fields;
  if (line !== null && !(Number.isSafeInteger(line) && Number(line) > 0)) {
    throw new ReportError('finding: line is invalid');
  }
  const id = readText(fields.id, 'finding: id', 20);
  if (!/^[\w-]+$/.test(id)) throw new ReportError('finding: id is invalid');
  return {
    id,
    severity: readChoice(fields.severity, 'finding: severity', SEVERITIES),
    category: readText(fields.category, 'finding: category', 60),
    path: readText(fields.path, 'finding: path'),
    line: line as number | null,
    evidence: {
      kind: readChoice(evidence.kind, 'evidence: kind', ['quote', 'missing']),
      text: readText(evidence.text, 'evidence: text'),
    },
    recommendation: readText(fields.recommendation, 'finding: recommendation'),
    verification: readChoice(
      fields.verification,
      'finding: verification',
      VERIFICATIONS,
    ),
  };
}

/** Accepts exactly one JSON object, also as the only fenced code block. */
export function parseReport(message: string): Report {
  if (message.length > MAX_REPORT_CHARACTERS) {
    throw new ReportError('the report is too long');
  }
  const text = message.trim();
  const fenced = /^```(?:json)?\n([^]*)\n```$/.exec(text)?.[1];
  let value: unknown;
  try {
    value = JSON.parse(fenced ?? text);
  } catch {
    throw new ReportError('the report is not one JSON object');
  }
  const fields = readObject(value, 'report', [
    ...['version', 'packetId', 'reviewer', 'attempt'],
    ...['reviewed', 'notReviewed', 'findings', 'verdict'],
  ]);
  if (fields.version !== 1) throw new ReportError('report: unknown version');
  const findings = readList(fields.findings, 'findings').map(readFinding);
  if (new Set(findings.map(({ id }) => id)).size !== findings.length) {
    throw new ReportError('two findings have the same id');
  }
  return {
    version: 1,
    packetId: readText(fields.packetId, 'report: packetId', 64),
    reviewer: readText(fields.reviewer, 'report: reviewer', 60),
    attempt: readText(fields.attempt, 'report: attempt', 200),
    reviewed: readList(fields.reviewed, 'reviewed').map((path) =>
      readText(path, 'reviewed: path'),
    ),
    notReviewed: readList(fields.notReviewed, 'notReviewed').map((entry) => {
      const { path, reason } = readObject(entry, 'notReviewed', [
        'path',
        'reason',
      ]);
      return {
        path: readText(path, 'notReviewed: path'),
        reason: readText(reason, 'notReviewed: reason'),
      };
    }),
    findings,
    verdict: readChoice(fields.verdict, 'report: verdict', VERDICTS),
  };
}

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Every text that the packet holds for an original path. */
function textsOf({ manifest, files }: Packet): Map<string, string[]> {
  const texts = new Map<string, string[]>();
  const add = (path: string, name?: string) => {
    const known = texts.get(path) ?? [];
    if (name) known.push(files.get(name)?.toString('utf8') ?? '');
    texts.set(path, known);
  };
  for (const { path, oldPath, file } of manifest.changes) {
    add(path, file);
    if (oldPath !== undefined) add(oldPath);
  }
  for (const { path, previous, proposed } of manifest.criteria) {
    add(path, previous);
    add(path, proposed);
  }
  for (const { path, file } of manifest.rules) add(path, file);
  return texts;
}

/** Throws if the report does not belong to this packet or contradicts it. */
export function compareReport(
  report: Report,
  packet: Packet,
  expected: { reviewer: string; attempt: string },
): void {
  const fail = (reason: string) => {
    throw new ReportError(reason);
  };
  if (report.packetId !== packet.id) fail('the packet ID is another one');
  if (report.reviewer !== expected.reviewer) fail('the reviewer is another');
  if (report.attempt !== expected.attempt) fail('the attempt is another one');

  const { changes, coverage } = packet.manifest;
  const listed = [
    ...report.reviewed,
    ...report.notReviewed.map(({ path }) => path),
  ].sort();
  const all = changes.map(({ path }) => path).sort();
  if (JSON.stringify(listed) !== JSON.stringify(all)) {
    fail('the listed files are not exactly the changed files');
  }
  const excluded = changes.filter((change) => change.excluded);
  if (excluded.some(({ path }) => report.reviewed.includes(path))) {
    fail('a file that is not in the packet is listed as reviewed');
  }

  const texts = textsOf(packet);
  const difference = packet.files.get('changes.diff')?.toString('utf8') ?? '';
  const withoutMarks = difference.replace(/^[-+ ]/gm, '');
  for (const { id, path, line, evidence } of report.findings) {
    const own = texts.get(path);
    if (!own) return fail(`finding ${id}: the path is not in the packet`);
    // Deleted text exists only in the difference, so its lines are unknown.
    const lines = own.map((text) => text.split('\n').length);
    if (line !== null && lines.length > 0 && line > Math.max(...lines)) {
      fail(`finding ${id}: the line does not exist`);
    }
    const quote = normalize(evidence.text);
    if (
      evidence.kind === 'quote' &&
      ![...own, difference, withoutMarks].some((text) =>
        normalize(text).includes(quote),
      )
    ) {
      fail(`finding ${id}: the quote is not in the packet`);
    }
  }

  const isComplete = coverage === 'complete' && report.notReviewed.length === 0;
  const verdict = report.findings.some(isBlocking)
    ? 'blocking-findings'
    : isComplete
      ? 'no-blocking-findings'
      : 'incomplete';
  if (report.verdict !== verdict) {
    fail('the verdict contradicts the findings or the coverage');
  }
}
