import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  dateOf,
  DAY_MS,
  makeAudit,
  makeException,
  makeLock,
} from '../helpers/audit-data.ts';

const CLI = fileURLToPath(
  new URL('../../tools/dependency-audit/cli.ts', import.meta.url),
);
const day = (offset: number) => dateOf(Date.now() + offset * DAY_MS);

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'dependency-audit-'));
  mkdirSync(join(project, 'security'));
  writeFileSync(join(project, 'package-lock.json'), JSON.stringify(makeLock()));
  writeExceptions({ reviewed: day(-1), expires: day(20) });
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function writeExceptions(changes: Record<string, unknown>) {
  writeFileSync(
    join(project, 'security', 'audit-exceptions.json'),
    JSON.stringify({ exceptions: [makeException(changes)] }),
  );
}

/** Runs the real command with a script in the place of npm. */
function runCli(npmScript: string | undefined) {
  const npm = join(project, 'fake-npm.mjs');
  if (npmScript !== undefined) writeFileSync(npm, npmScript);
  // Windows ignores case in variable names, and Vitest can pass them in upper
  // case. Without this filter, the real npm would answer instead of the script.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^npm_execpath$/i.test(name),
    ),
  );
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI], {
    cwd: project,
    encoding: 'utf8',
    env: { ...inherited, npm_execpath: npmScript === undefined ? '' : npm },
  });
  return { status, stdout, stderr };
}

const answer = (audit: unknown, exitCode: number) =>
  `process.stdout.write(${JSON.stringify(JSON.stringify(audit))});process.exitCode=${exitCode};`;

describe('npm run audit:deps', () => {
  it('ends with 0 for a covered finding and shows it', () => {
    const result = runCli(answer(makeAudit(), 1));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('EXCEPTED');
  });

  it('ends with 1 for a high finding without an exception', () => {
    writeFileSync(
      join(project, 'security', 'audit-exceptions.json'),
      '{"exceptions":[]}',
    );
    const result = runCli(answer(makeAudit(), 1));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('BLOCKING');
  });

  it('ends with 1 when the exception expired yesterday', () => {
    writeExceptions({ reviewed: day(-20), expires: day(-1) });
    expect(runCli(answer(makeAudit(), 1)).status).toBe(1);
  });

  it.each([
    ['npm prints an error report', answer({ error: { code: 'E503' } }, 1)],
    ['npm prints nothing', 'process.exitCode = 1;'],
    ['npm prints nothing and reports success', ''],
    ['npm prints a partial report', "process.stdout.write('{\"audit');"],
    ['npm is killed', 'process.kill(process.pid, "SIGKILL");'],
    ['npm is unknown', undefined],
  ])('ends with 2 when %s', (_, script) => {
    const result = runCli(script);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no reliable result');
  });

  it.each(['package-lock.json', 'security/audit-exceptions.json'])(
    'ends with 2 when %s is missing',
    (file) => {
      rmSync(join(project, file));
      expect(runCli(answer(makeAudit(), 1)).status).toBe(2);
    },
  );
});
