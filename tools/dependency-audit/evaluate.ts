/**
 * Compares the output of `npm audit --json` with reviewed exceptions.
 * Policy: docs/adr/0007-vulnerability-exceptions.md
 */

const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

const DAY_MS = 86_400_000;
export const MAX_EXCEPTION_DAYS = 30;
const MAX_PATHS = 1000;
const GHSA = /GHSA(?:-[a-z0-9]{4}){3}$/;

/** The input cannot be trusted, so no verdict is possible (exit code 2). */
export class AuditInputError extends Error {}

export interface AuditException {
  id: string;
  package: string;
  severity: Severity;
  affectedRange: string;
  installedVersion: string;
  paths: string[];
  rationale: string;
  mitigation: string;
  reviewed: string;
  expires: string;
}

export interface Finding {
  id: string;
  package: string;
  severity: Severity;
  affectedRange: string;
  title: string;
  installedVersions: string[];
  paths: string[];
}

export interface FindingResult extends Finding {
  blocking: boolean;
  status: string;
}

export interface Evaluation {
  findings: FindingResult[];
  expired: AuditException[];
  unused: AuditException[];
  passed: boolean;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectAt(value: unknown, what: string): JsonObject {
  if (!isObject(value)) throw new AuditInputError(`${what} is not an object`);
  return value;
}

function textAt(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AuditInputError(`${what} is missing or empty`);
  }
  return value;
}

function severityAt(value: unknown, what: string): Severity {
  const severity = SEVERITIES.find((name) => name === value);
  if (!severity) throw new AuditInputError(`${what} has an unknown severity`);
  return severity;
}

function parseJson(text: string, what: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AuditInputError(`${what} is not valid JSON`);
  }
  return objectAt(value, what);
}

const isBlocking = (severity: Severity) =>
  severity === 'high' || severity === 'critical';

// --- Lockfile ---------------------------------------------------------------

export interface Lockfile {
  packages: Record<string, JsonObject>;
}

export function parseLockfile(text: string): Lockfile {
  const lock = parseJson(text, 'package-lock.json');
  if (lock.lockfileVersion !== 3) {
    throw new AuditInputError('package-lock.json must have lockfileVersion 3');
  }
  const packages = objectAt(lock.packages, 'packages in package-lock.json');
  objectAt(packages[''], 'the root entry in package-lock.json');
  for (const [location, entry] of Object.entries(packages)) {
    objectAt(entry, `${location} in package-lock.json`);
  }
  return { packages: packages as Record<string, JsonObject> };
}

/** Finds a dependency the way Node.js does: nearest `node_modules` first. */
function resolveDependency(lock: Lockfile, from: string, name: string) {
  for (let base = from; ;) {
    const location = `${base ? `${base}/` : ''}node_modules/${name}`;
    if (Object.hasOwn(lock.packages, location)) return location;
    if (base === '') return undefined;
    const parent = base.lastIndexOf('/node_modules/');
    base = parent === -1 ? '' : base.slice(0, parent);
  }
}

function buildDependents(lock: Lockfile): Map<string, Set<string>> {
  const dependents = new Map<string, Set<string>>();
  for (const [location, entry] of Object.entries(lock.packages)) {
    const groups = [
      entry.dependencies,
      entry.optionalDependencies,
      entry.peerDependencies,
      location === '' ? entry.devDependencies : undefined,
    ];
    for (const name of groups.flatMap((g) =>
      isObject(g) ? Object.keys(g) : [],
    )) {
      const target = resolveDependency(lock, location, name);
      if (target === undefined) continue;
      const known = dependents.get(target) ?? new Set();
      dependents.set(target, known.add(location));
    }
  }
  return dependents;
}

function label(lock: Lockfile, location: string): string {
  const entry = lock.packages[location];
  const name =
    typeof entry?.name === 'string'
      ? entry.name
      : location.slice(location.lastIndexOf('node_modules/') + 13);
  return `${name}@${String(entry?.version)}`;
}

/** Every path from a direct dependency to the package at `location`. */
export function dependencyPaths(lock: Lockfile, location: string): string[] {
  const dependents = buildDependents(lock);
  const paths: string[] = [];
  const walk = (current: string, trail: string[]) => {
    for (const parent of dependents.get(current) ?? []) {
      if (parent === '') {
        paths.push(trail.map((step) => label(lock, step)).join(' > '));
        if (paths.length > MAX_PATHS) {
          throw new AuditInputError(`Too many dependency paths to ${location}`);
        }
      } else if (!trail.includes(parent)) {
        walk(parent, [parent, ...trail]);
      }
    }
  };
  walk(location, [location]);
  if (paths.length === 0) {
    throw new AuditInputError(`No dependency path leads to ${location}`);
  }
  return [...new Set(paths)].sort();
}

// --- npm audit output -------------------------------------------------------

export function parseFindings(
  text: string,
  exitCode: number,
  lock: Lockfile,
): Finding[] {
  const report = parseJson(text, 'npm audit output');
  if (report.error !== undefined || report.auditReportVersion !== 2) {
    throw new AuditInputError('npm audit did not return a version 2 report');
  }
  const entries = objectAt(report.vulnerabilities, 'vulnerabilities');
  const metadata = objectAt(report.metadata, 'metadata');
  const counts = objectAt(metadata.vulnerabilities, 'vulnerability counts');
  const audited = objectAt(metadata.dependencies, 'dependency counts');

  const total = Object.keys(entries).length;
  if (counts.total !== total) {
    throw new AuditInputError('npm audit counts do not match its findings');
  }
  if (exitCode !== (total === 0 ? 0 : 1)) {
    throw new AuditInputError(
      `npm audit ended with unexpected code ${exitCode}`,
    );
  }
  const locked = Object.keys(lock.packages).length - 1;
  if (audited.total !== locked) {
    throw new AuditInputError(
      `npm audit covered ${String(audited.total)} of ${locked} locked packages`,
    );
  }

  const findings = new Map<string, Finding>();
  for (const [name, value] of Object.entries(entries)) {
    const entry = objectAt(value, name);
    if (!Array.isArray(entry.via) || !Array.isArray(entry.nodes)) {
      throw new AuditInputError(`${name} has no advisories or locations`);
    }
    severityAt(entry.severity, name);
    for (const via of entry.via as unknown[]) {
      if (typeof via === 'string') continue;
      const advisory = objectAt(via, `An advisory of ${name}`);
      const id = GHSA.exec(
        textAt(advisory.url, `Advisory URL of ${name}`),
      )?.[0];
      if (id === undefined) {
        throw new AuditInputError(
          `An advisory of ${name} has no GHSA identifier`,
        );
      }
      const locations = (entry.nodes as unknown[]).map((node) => {
        const location = textAt(node, `Location of ${name}`);
        if (!Object.hasOwn(lock.packages, location)) {
          throw new AuditInputError(`${location} is not in package-lock.json`);
        }
        return location;
      });
      findings.set(`${id} ${name}`, {
        id,
        package: name,
        severity: severityAt(advisory.severity, id),
        affectedRange: textAt(advisory.range, `Range of ${id}`),
        title: textAt(advisory.title, `Title of ${id}`),
        installedVersions: [
          ...new Set(locations.map((l) => String(lock.packages[l]?.version))),
        ].sort(),
        paths: [
          ...new Set(locations.flatMap((l) => dependencyPaths(lock, l))),
        ].sort(),
      });
    }
  }

  // Each affected package must lead to an advisory that explains its severity.
  for (const name of Object.keys(entries)) {
    const seen = new Set<string>();
    const queue = [name];
    let explained = -1;
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const entry = objectAt(entries[next], `${next}, named by ${name},`);
      for (const via of entry.via as unknown[]) {
        if (typeof via === 'string') queue.push(via);
        else {
          const severity = severityAt(objectAt(via, next).severity, next);
          explained = Math.max(explained, SEVERITIES.indexOf(severity));
        }
      }
    }
    const own = severityAt(objectAt(entries[name], name).severity, name);
    if (explained < SEVERITIES.indexOf(own)) {
      throw new AuditInputError(`No advisory explains the severity of ${name}`);
    }
  }
  return [...findings.values()];
}

// --- Exceptions -------------------------------------------------------------

const FIELDS = [
  'id',
  'package',
  'severity',
  'affectedRange',
  'installedVersion',
  'paths',
  'rationale',
  'mitigation',
  'reviewed',
  'expires',
];

function dayAt(value: unknown, what: string): number {
  const text = textAt(value, what);
  const time = Date.parse(`${text}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
    Number.isNaN(time) ||
    new Date(time).toISOString().slice(0, 10) !== text
  ) {
    throw new AuditInputError(`${what} is not a date (YYYY-MM-DD)`);
  }
  return time;
}

export function parseExceptions(text: string): AuditException[] {
  const file = parseJson(text, 'The exceptions file');
  if (!Array.isArray(file.exceptions)) {
    throw new AuditInputError('The exceptions file has no list of exceptions');
  }
  const seen = new Set<string>();
  return (file.exceptions as unknown[]).map((value, index) => {
    const what = `Exception ${index + 1}`;
    const entry = objectAt(value, what);
    const unknown = Object.keys(entry).filter((key) => !FIELDS.includes(key));
    if (unknown.length > 0) {
      throw new AuditInputError(
        `${what} has unknown fields: ${unknown.join()}`,
      );
    }
    const id = textAt(entry.id, `${what}: id`);
    if (!new RegExp(`^${GHSA.source}`).test(id)) {
      throw new AuditInputError(`${what}: id is not an exact GHSA identifier`);
    }
    const exception: AuditException = {
      id,
      package: textAt(entry.package, `${id}: package`),
      severity: severityAt(entry.severity, id),
      affectedRange: textAt(entry.affectedRange, `${id}: affectedRange`),
      installedVersion: textAt(entry.installedVersion, `${id}: version`),
      paths: Array.isArray(entry.paths)
        ? (entry.paths as unknown[]).map((p) => textAt(p, `${id}: path`))
        : [],
      rationale: textAt(entry.rationale, `${id}: rationale`),
      mitigation: textAt(entry.mitigation, `${id}: mitigation`),
      reviewed: textAt(entry.reviewed, `${id}: reviewed`),
      expires: textAt(entry.expires, `${id}: expires`),
    };
    if (exception.paths.length === 0) {
      throw new AuditInputError(`${id}: paths is missing or empty`);
    }
    const days =
      (dayAt(exception.expires, `${id}: expires`) -
        dayAt(exception.reviewed, `${id}: reviewed`)) /
      DAY_MS;
    if (days < 0 || days > MAX_EXCEPTION_DAYS) {
      throw new AuditInputError(
        `${id}: expires must be at most ${MAX_EXCEPTION_DAYS} days after reviewed`,
      );
    }
    const key = `${id} ${exception.package}`;
    if (seen.has(key)) throw new AuditInputError(`${id}: duplicate exception`);
    seen.add(key);
    return exception;
  });
}

// --- Verdict ----------------------------------------------------------------

function mismatch(finding: Finding, exception: AuditException) {
  if (finding.severity !== exception.severity) return 'severity changed';
  if (finding.affectedRange !== exception.affectedRange) return 'range changed';
  if (finding.installedVersions.some((v) => v !== exception.installedVersion)) {
    return 'other version installed';
  }
  if (finding.paths.some((path) => !exception.paths.includes(path))) {
    return 'new dependency path';
  }
  return undefined;
}

export function evaluate(
  findings: Finding[],
  exceptions: AuditException[],
  now: Date,
): Evaluation {
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  for (const { id, reviewed } of exceptions) {
    if (Date.parse(`${reviewed}T00:00:00Z`) > today) {
      throw new AuditInputError(`${id}: reviewed is in the future`);
    }
  }
  const expired = exceptions.filter(
    ({ expires }) => Date.parse(`${expires}T00:00:00Z`) < today,
  );
  const used = new Set<AuditException>();

  const results = findings.map((finding): FindingResult => {
    const exception = exceptions.find(
      (e) => e.id === finding.id && e.package === finding.package,
    );
    if (exception) used.add(exception);
    const problem = !exception
      ? 'no exception'
      : expired.includes(exception)
        ? 'exception expired'
        : mismatch(finding, exception);
    if (exception && problem === undefined) {
      const status = `EXCEPTED until ${exception.expires}`;
      return { ...finding, blocking: false, status };
    }
    const blocking = isBlocking(finding.severity);
    const status = `${blocking ? 'BLOCKING' : 'REPORTED'} (${problem})`;
    return { ...finding, blocking, status };
  });

  return {
    findings: results,
    expired,
    unused: exceptions.filter((e) => !used.has(e)),
    passed: expired.length === 0 && !results.some((r) => r.blocking),
  };
}

/** Registry text is untrusted: keep it on one line, without control characters. */
const clean = (text: string) => text.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();

export function renderReport(result: Evaluation): string {
  const order = (f: Finding) => -SEVERITIES.indexOf(f.severity);
  const lines = [
    `Dependency audit: ${result.findings.length} advisories found`,
  ];
  for (const f of [...result.findings].sort((a, b) => order(a) - order(b))) {
    lines.push(
      '',
      `- ${f.severity.toUpperCase()} ${f.id} ${clean(f.package)}@${f.installedVersions.join(', ')}: ${clean(f.status)}`,
      `  ${clean(f.title)}`,
      `  Affected: ${clean(f.affectedRange)}`,
      ...f.paths.map((path) => `  Path: ${clean(path)}`),
    );
  }
  lines.push('');
  for (const e of result.expired) {
    lines.push(`Expired exception: ${e.id} ${clean(e.package)} (${e.expires})`);
  }
  for (const e of result.unused) {
    lines.push(`Unused exception, remove it: ${e.id} ${clean(e.package)}`);
  }
  lines.push(result.passed ? 'Result: PASSED' : 'Result: FAILED');
  return lines.join('\n');
}
