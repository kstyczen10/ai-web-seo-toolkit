import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const folder = new URL('../../.github/workflows/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, folder), 'utf8');
const count = (content: string, pattern: RegExp) =>
  content.match(pattern)?.length ?? 0;
const jobNames = (content: string) =>
  [...content.matchAll(/^ {4}name: (.+)$/gm)].map((match) => match[1]);

describe.each(readdirSync(folder))('workflow %s', (name) => {
  const content = read(name);

  it('pins every action to a commit and names its version', () => {
    const uses = count(content, /\buses:/g);
    expect(uses).toBeGreaterThan(0);
    expect(count(content, /\buses: [\w/-]+@[0-9a-f]{40} # v[\d.]+$/gm)).toBe(
      uses,
    );
  });

  it('can only read the repository and uses no secrets', () => {
    expect(content).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(count(content, /permissions:/g)).toBe(1);
    expect(content).not.toMatch(/secrets\.|github\.token|pull_request_target/);
    expect(count(content, /persist-credentials: false/g)).toBe(
      count(content, /actions\/checkout@/g),
    );
  });

  it('does not ignore failures', () => {
    expect(content).not.toMatch(/continue-on-error|\|\||set \+e|^\s+if:/m);
  });
});

describe('required checks', () => {
  // Branch protection refers to these names (docs/adr/0006).
  it('keeps the job names that protect main', () => {
    const ci = read('ci.yml');
    expect(jobNames(ci)).toEqual([
      'Verify (${{ matrix.os }}, Node ${{ matrix.node }})',
      'Dependency audit',
      'Secret scan (full history)',
    ]);
    expect(
      [...ci.matchAll(/- \{ os: (\S+), node: (\S+) \}/g)].map((match) =>
        match.slice(1),
      ),
    ).toEqual([
      ['ubuntu-24.04', '26.15.1'],
      ['ubuntu-24.04', '24.24.0'],
      ['windows-2025', '26.15.1'],
    ]);
  });

  it('runs both secret scans over the full history', () => {
    const job = read('ci.yml').split('\n  secret-scan:\n')[1] ?? '';
    expect(job).toContain('fetch-depth: 0');
    expect(job).toContain('sha256sum --check --strict');
    expect(job).toContain('gitleaks" git --redact --verbose --exit-code 1 .');
    expect(job).toContain(
      'run: node tools/secret-scan/cli.ts "$RUNNER_TEMP/gitleaks"',
    );
  });
});

describe('weekly audit', () => {
  const weekly = read('weekly-audit.yml');

  it('runs the same audit on a schedule', () => {
    expect(weekly).toMatch(/^ {2}schedule:\n(?: {4}#.*\n)? {4}- cron: '.+'$/m);
    expect(weekly).toContain('run: npm run audit:deps');
  });

  it('cannot be mistaken for a required check', () => {
    expect(jobNames(weekly)).toEqual(['Weekly dependency audit']);
  });
});
