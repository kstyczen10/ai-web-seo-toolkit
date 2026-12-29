import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const pathOf = (name: string) =>
  fileURLToPath(new URL(`../../${name}`, import.meta.url));
const CLI = pathOf('tools/secret-scan/cli.ts');
const FAKE = [process.execPath, pathOf('tests/helpers/fake-gitleaks.ts')];
// Put together here, so that this file contains no complete token.
const TOKEN = ['ghp', 'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY1zA2'].join('_');
const TOKEN_LINE = `{"token":"${TOKEN}"}\n`;

let root: string;
let project: string;
let temporary: string;

const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
);

function git(...args: string[]) {
  const settings = ['user.name=Test', 'user.email=test@example.invalid']
    .concat('commit.gpgsign=false', 'core.autocrlf=false')
    .flatMap((setting) => ['-c', setting]);
  execFileSync('git', [...settings, ...args], {
    cwd: project,
    env: environment,
    stdio: 'pipe',
  });
}

function commit(files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(project, name), content);
  }
  git('add', '--all');
  git('commit', '--quiet', '--message', 'change');
}

function remove(name: string) {
  rmSync(join(project, name));
  git('add', '--all');
  git('commit', '--quiet', '--message', 'remove');
}

function scan(
  extra: Record<string, string> = {},
  command: string[] = FAKE,
  folder = project,
) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [CLI, ...command],
    {
      cwd: folder,
      encoding: 'utf8',
      env: {
        ...environment,
        TMPDIR: temporary,
        TEMP: temporary,
        TMP: temporary,
        ...extra,
      },
    },
  );
  return { status, stdout, stderr, output: stdout + stderr };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'secret-scan-test-'));
  project = join(root, 'project');
  temporary = join(root, 'temporary');
  mkdirSync(project);
  mkdirSync(temporary);
  git('init', '--quiet', '--initial-branch=main', '--template=');
  commit({ 'readme.txt': 'Hello\n' });
});

afterEach(() => {
  // Holds for every test below: no copy of the history is left behind.
  const leftovers = readdirSync(temporary);
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  expect(leftovers).toEqual([]);
});

describe('secret scan of the history', { timeout: 60_000 }, () => {
  it('ends with 0 for a clean history, after the control test', () => {
    const result = scan();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Control test: the invented token was');
    expect(result.stdout).toContain('Result: PASSED');
  });

  it('finds a deleted secret in package-lock.json without showing it', () => {
    commit({ 'package-lock.json': `{}\n${TOKEN_LINE}` });
    remove('package-lock.json');
    const result = scan();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      'github-pat in "package-lock.json", line 2',
    );
    expect(result.output).not.toContain(TOKEN);
  });

  it('finds a secret in a file that looks binary', () => {
    commit({ 'offer.pdf': `%PDF-1.7\n${TOKEN_LINE}` });
    expect(scan().status).toBe(1);
  });

  it('finds a secret that only another branch contains', () => {
    git('switch', '--quiet', '--create', 'other');
    commit({ 'notes.txt': TOKEN_LINE });
    git('switch', '--quiet', 'main');
    expect(scan().status).toBe(1);
  });

  it('finds a secret that only a merge commit contains', () => {
    git('switch', '--quiet', '--create', 'other');
    commit({ 'other.txt': 'other\n' });
    git('switch', '--quiet', 'main');
    commit({ 'main.txt': 'main\n' });
    git('merge', '--quiet', '--no-commit', '--no-ff', 'other');
    commit({ 'merged.txt': TOKEN_LINE });
    remove('merged.txt');
    expect(scan().status).toBe(1);
  });

  it('scans identical content once', () => {
    commit({ 'a.txt': 'same\n', 'b.txt': 'same\n', 'empty.txt': '' });
    expect(scan().stdout).toContain('Scanned 3 distinct file versions');
  });

  it('ignores environment settings that could weaken the scan', () => {
    commit({ 'notes.txt': TOKEN_LINE });
    const elsewhere = join(root, 'elsewhere.git');
    const result = scan({ GITLEAKS_CONFIG: 'x', GIT_DIR: elsewhere });
    expect(result.status).toBe(1);
  });

  it.each([
    'blind',
    'crash',
    'skipped bytes',
    'no byte count',
    'no report',
    'invalid report',
    'hidden leak',
  ])('ends with 2 when Gitleaks has the fault: %s', (fault) => {
    commit({ 'notes.txt': TOKEN_LINE });
    const result = scan({ FAKE_FAULT: fault });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no reliable result');
    expect(result.output).not.toContain(TOKEN);
  });

  it('ends with 2 when Gitleaks fails but reports no secrets', () => {
    expect(scan({ FAKE_FAULT: 'partial scan' }).status).toBe(2);
  });

  it('ends with 2 for a shallow clone', () => {
    commit({ 'notes.txt': 'second commit\n' });
    const url = `file://${project.replaceAll('\\', '/').replace(/^(?!\/)/, '/')}`;
    git('clone', '--quiet', '--depth=1', url, join(root, 'shallow'));
    const result = scan({}, FAKE, join(root, 'shallow'));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('shallow');
  });

  it('ends with 2 outside a repository', () => {
    expect(scan({}, FAKE, root).status).toBe(2);
  });

  it.each([
    ['no command', []],
    ['an unknown program', ['does-not-exist-gitleaks']],
  ])('ends with 2 for %s', (_, command) => {
    expect(scan({}, command).status).toBe(2);
  });

  // Windows has no such signal: it ends the process without a chance to react.
  it.skipIf(process.platform === 'win32')(
    'ends with 2 and cleans up when it is told to stop',
    () => {
      expect(scan({ FAKE_FAULT: 'signal' }).status).toBe(2);
    },
  );
});
