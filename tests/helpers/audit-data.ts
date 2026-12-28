/** A small project: `site` uses `tool`, which uses the vulnerable `parser`. */
export const PATH = 'site@1.0.0 > tool@2.0.0 > parser@3.0.0';
export const HIGH_ID = 'GHSA-aaaa-bbbb-cccc';
export const OTHER_ID = 'GHSA-dddd-eeee-ffff';
export const DAY_MS = 86_400_000;

export const dateOf = (time: number) =>
  new Date(time).toISOString().slice(0, 10);

export function makeLock() {
  return {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { site: '1.0.0' } },
      'node_modules/site': { version: '1.0.0', dependencies: { tool: '2' } },
      'node_modules/tool': { version: '2.0.0', dependencies: { parser: '3' } },
      'node_modules/parser': { version: '3.0.0' },
    } as Record<string, Record<string, unknown>>,
  };
}

export function makeAdvisory(changes: Record<string, unknown> = {}) {
  return {
    title: 'parser uses too much memory',
    url: `https://github.com/advisories/${HIGH_ID}`,
    severity: 'high',
    range: '<4.0.0',
    ...changes,
  };
}

export function makeAudit(advisories: unknown[] = [makeAdvisory()]) {
  return {
    auditReportVersion: 2,
    vulnerabilities: {
      parser: {
        severity: 'high',
        via: advisories,
        nodes: ['node_modules/parser'],
      },
      tool: { severity: 'high', via: ['parser'], nodes: ['node_modules/tool'] },
    } as Record<string, Record<string, unknown>>,
    metadata: {
      vulnerabilities: { total: 2 } as Record<string, number>,
      dependencies: { total: 3 } as Record<string, number>,
    },
  };
}

export function makeCleanAudit() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: { vulnerabilities: { total: 0 }, dependencies: { total: 3 } },
  };
}

export function makeException(changes: Record<string, unknown> = {}) {
  return {
    id: HIGH_ID,
    package: 'parser',
    severity: 'high',
    affectedRange: '<4.0.0',
    installedVersion: '3.0.0',
    paths: [PATH],
    rationale: 'Not reachable.',
    mitigation: 'Feature stays off.',
    reviewed: '2026-12-28',
    expires: '2027-01-27',
    ...changes,
  };
}
