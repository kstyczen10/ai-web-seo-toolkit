import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as base } from 'vitest';
import type { TestRepository } from '../helpers/review-repository.ts';
import {
  CRITERIA,
  FAKE_GITLEAKS,
  freshRepository,
} from '../helpers/review-repository.ts';

const it = base.extend<{ repo: TestRepository }>({
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use) => {
    const repo = freshRepository();
    repo.write('src/a.ts', 'export const a = 2;\n');
    await use(repo);
    repo.remove();
  },
});
// Each build starts many programs, which takes time on a busy computer.
const options = { timeout: 60_000 };

const hasPacket = (repo: TestRepository) =>
  existsSync(join(repo.project, 'build/review/packet'));

describe('Gitleaks without a reliable result', options, () => {
  const faults = ['crash', 'blind', 'skipped bytes', 'no report'];
  it.for([
    ...faults.map((fault) => `FAKE_FAULT="${fault}"`),
    'FAKE_VERSION=8.0.0',
  ])('stops the packet: %s', async (setting, { repo }) => {
    repo.write('../fault.env', `${setting}\n`);
    const [node = '', fake = ''] = FAKE_GITLEAKS;
    const file = `--env-file=${join(repo.root, 'fault.env')}`;
    await expect(repo.build({ gitleaks: [node, file, fake] })).rejects.toThrow(
      /Gitleaks|control test/,
    );
    expect(hasPacket(repo)).toBe(false);
  });

  it('stops the packet if the program is missing', async ({ repo }) => {
    const gitleaks = [join(repo.root, 'missing')];
    await expect(repo.build({ gitleaks })).rejects.toThrow('Gitleaks');
  });
});

describe('command line', options, () => {
  const CLI = fileURLToPath(
    new URL('../../tools/review-packet/cli.ts', import.meta.url),
  );
  const run = (repo: TestRepository, ...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [CLI, ...args],
      { cwd: repo.project, encoding: 'utf8' },
    );
    return { status, output: stdout + stderr };
  };
  const build = ['build', '--criteria', CRITERIA];

  it(
    'runs the real checks and reports them',
    { timeout: 60_000 },
    ({ repo }) => {
      const passes = 'node -e ""';
      const scripts: Record<string, string> = {
        ...{ 'format:check': passes, lint: passes, check: passes },
        ...{ 'test:unit': passes, build: passes },
      };
      repo.write('package.json', JSON.stringify({ scripts }));
      const args = [...build, '--gitleaks', ...FAKE_GITLEAKS];
      const passed = run(repo, ...args);
      expect(passed.output).toContain('Coverage: complete');
      expect(passed.status).toBe(0);
      expect(
        repo
          .packet()
          .checks.map(({ name }) => name)
          .sort(),
      ).toEqual(Object.keys(scripts).sort());

      scripts.lint = 'node -e "process.exit(1)"';
      repo.write('package.json', JSON.stringify({ scripts }));
      const failed = run(repo, ...args);
      expect(failed.output).toContain('Check failed: lint');
      expect(failed.status).toBe(1);
    },
  );

  it('has no result for wrong use or without Gitleaks', ({ repo }) => {
    expect(run(repo).status).toBe(2);
    expect(run(repo, 'build').status).toBe(2);
    expect(run(repo, 'build', '--force').status).toBe(2);
    expect(run(repo, 'check', 'x').status).toBe(2);
    const { status, output } = run(repo, 'check');
    expect(status).toBe(2);
    expect(output).toContain('NO RELIABLE RESULT');
    expect(output).toContain('not an approval');
  });
});
