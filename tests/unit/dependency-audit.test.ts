import { describe, expect, it } from 'vitest';
import {
  AuditInputError,
  dependencyPaths,
  evaluate,
  parseExceptions,
  parseFindings,
  parseLockfile,
  renderReport,
} from '../../tools/dependency-audit/evaluate.ts';
import {
  HIGH_ID,
  makeAdvisory,
  makeAudit,
  makeCleanAudit,
  makeException,
  makeLock,
  OTHER_ID,
  PATH,
} from '../helpers/audit-data.ts';

const TODAY = new Date('2026-12-29T12:00:00Z');

const exceptionsFrom = (...list: unknown[]) =>
  parseExceptions(JSON.stringify({ exceptions: list }));

function run({
  audit = makeAudit() as unknown,
  lock = makeLock(),
  exceptions = [makeException()] as unknown[],
  exitCode = 1,
  now = TODAY,
} = {}) {
  const findings = parseFindings(
    JSON.stringify(audit),
    exitCode,
    parseLockfile(JSON.stringify(lock)),
  );
  return evaluate(findings, exceptionsFrom(...exceptions), now);
}

describe('verdict', () => {
  it('passes a finding with an exact exception and still reports it', () => {
    const result = run();
    expect(result.passed).toBe(true);
    const report = renderReport(result);
    expect(report).toContain(HIGH_ID);
    expect(report).toContain('EXCEPTED until 2027-01-27');
    expect(report).toContain(PATH);
  });

  it.each(['high', 'critical'])('fails a new %s finding', (severity) => {
    const extra = makeAdvisory({
      url: `https://github.com/advisories/${OTHER_ID}`,
      severity,
    });
    const result = run({ audit: makeAudit([makeAdvisory(), extra]) });
    expect(result.passed).toBe(false);
    expect(renderReport(result)).toContain(
      `${OTHER_ID} parser@3.0.0: BLOCKING`,
    );
  });

  it('reports a new moderate finding without failing', () => {
    const extra = makeAdvisory({
      url: `https://github.com/advisories/${OTHER_ID}`,
      severity: 'moderate',
    });
    const result = run({ audit: makeAudit([makeAdvisory(), extra]) });
    expect(result.passed).toBe(true);
    expect(renderReport(result)).toContain(
      `${OTHER_ID} parser@3.0.0: REPORTED`,
    );
  });

  it.each([
    ['package', { package: 'tool' }, 'no exception'],
    ['severity', { severity: 'moderate' }, 'severity changed'],
    ['affected range', { affectedRange: '<3.5.0' }, 'range changed'],
    ['version', { installedVersion: '3.0.1' }, 'other version installed'],
    ['path', { paths: ['site@1.0.0 > parser@3.0.0'] }, 'new dependency path'],
  ])('does not apply an exception with another %s', (_, changes, reason) => {
    const result = run({ exceptions: [makeException(changes)] });
    expect(result.passed).toBe(false);
    expect(renderReport(result)).toContain(`BLOCKING (${reason})`);
  });

  it('fails when the package becomes reachable through a second path', () => {
    const lock = makeLock();
    lock.packages[''] = { dependencies: { site: '1.0.0', parser: '3.0.0' } };
    expect(run({ lock }).passed).toBe(false);
  });

  it('fails when a second copy with another version is affected', () => {
    const lock = makeLock();
    lock.packages['node_modules/site/node_modules/parser'] = {
      version: '2.9.0',
    };
    lock.packages['node_modules/site'] = {
      version: '1.0.0',
      dependencies: { tool: '2', parser: '2' },
    };
    const audit = makeAudit();
    audit.metadata.dependencies.total = 4;
    audit.vulnerabilities.parser!.nodes = [
      'node_modules/parser',
      'node_modules/site/node_modules/parser',
    ];
    expect(run({ audit, lock }).passed).toBe(false);
  });

  it('accepts the last valid day and fails on the day after', () => {
    expect(run({ now: new Date('2027-01-27T23:59:59Z') }).passed).toBe(true);
    const late = run({ now: new Date('2027-01-28T00:00:00Z') });
    expect(late.passed).toBe(false);
    expect(renderReport(late)).toContain('Expired exception');
    expect(renderReport(late)).toContain('BLOCKING (exception expired)');
  });

  it('fails for an expired exception even if npm finds nothing', () => {
    const now = new Date('2027-02-01T00:00:00Z');
    expect(run({ audit: makeCleanAudit(), exitCode: 0, now }).passed).toBe(
      false,
    );
  });

  it('names exceptions that are no longer needed', () => {
    const result = run({ audit: makeCleanAudit(), exitCode: 0 });
    expect(result.passed).toBe(true);
    expect(renderReport(result)).toContain('Unused exception');
  });

  it('keeps registry text on one line, so it cannot give CI commands', () => {
    const title = 'bad\n::set-output name=x::y\u001b[2K';
    const report = renderReport(
      run({ audit: makeAudit([makeAdvisory({ title })]) }),
    );
    expect(report).not.toMatch(/^\s*::/m);
    expect(report).not.toContain('\u001b');
  });
});

describe('npm audit output', () => {
  const changed = (edit: (audit: ReturnType<typeof makeAudit>) => void) => {
    const audit = makeAudit();
    edit(audit);
    return audit;
  };

  it.each<[string, unknown, number]>([
    ['an npm error', { error: { code: 'ENOAUDIT' } }, 1],
    ['a list', [], 1],
    ['another report version', { ...makeAudit(), auditReportVersion: 1 }, 1],
    ['no metadata', { ...makeAudit(), metadata: undefined }, 1],
    ['code 0 with findings', makeAudit(), 0],
    ['code 1 without findings', makeCleanAudit(), 1],
    ['an unknown exit code', makeAudit(), 7],
    [
      'counts that hide a finding',
      changed((a) => (a.metadata.vulnerabilities.total = 1)),
      1,
    ],
    [
      'an audit that skipped packages',
      changed((a) => (a.metadata.dependencies.total = 2)),
      1,
    ],
    [
      'an unknown severity',
      makeAudit([makeAdvisory({ severity: 'urgent' })]),
      1,
    ],
    ['an advisory without GHSA', makeAudit([makeAdvisory({ url: 'x' })]), 1],
    ['a high package without a high advisory', makeAudit([]), 1],
    [
      'a location outside the lockfile',
      changed((a) => (a.vulnerabilities.parser!.nodes = ['node_modules/x'])),
      1,
    ],
  ])('rejects %s', (_, audit, exitCode) => {
    expect(() => run({ audit, exitCode })).toThrow(AuditInputError);
  });

  it('rejects text that is not JSON', () => {
    const lock = parseLockfile(JSON.stringify(makeLock()));
    expect(() => parseFindings('', 1, lock)).toThrow('not valid JSON');
  });
});

describe('exceptions file', () => {
  it.each<[string, Record<string, unknown>]>([
    ['more than 30 days', { expires: '2027-01-28' }],
    ['an expiry before the review', { expires: '2026-12-27' }],
    ['an impossible date', { expires: '2027-02-30' }],
    ['no expiry', { expires: undefined }],
    ['no rationale', { rationale: ' ' }],
    ['no mitigation', { mitigation: undefined }],
    ['no paths', { paths: [] }],
    ['a wildcard id', { id: '*' }],
    ['an unknown field', { note: 'x' }],
  ])('rejects %s', (_, changes) => {
    expect(() => exceptionsFrom(makeException(changes))).toThrow(
      AuditInputError,
    );
  });

  it('rejects duplicates and a review date in the future', () => {
    expect(() => exceptionsFrom(makeException(), makeException())).toThrow(
      'duplicate',
    );
    const now = new Date('2026-12-27T12:00:00Z');
    expect(() => run({ now })).toThrow('in the future');
  });
});

describe('dependency paths', () => {
  it('survives dependency cycles', () => {
    const lock = makeLock();
    lock.packages['node_modules/parser'] = {
      version: '3.0.0',
      dependencies: { tool: '2' },
    };
    const parsed = parseLockfile(JSON.stringify(lock));
    expect(dependencyPaths(parsed, 'node_modules/parser')).toEqual([PATH]);
  });
});
