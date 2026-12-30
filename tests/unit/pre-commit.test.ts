import { spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as base } from 'vitest';
import { GITLEAKS_VERSION } from '../../tools/pre-commit/check.ts';

const pathOf = (name: string) =>
  fileURLToPath(new URL(`../../${name}`, import.meta.url));
const CLI = pathOf('tools/pre-commit/cli.ts');
const FAKE = [process.execPath, pathOf('tests/helpers/fake-gitleaks.ts')];
// Put together here, so that this file contains no complete token.
const TOKEN = ['ghp', 'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY1zA2'].join('_');

// The tests can themselves run inside a Git hook.
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:GIT_|FAKE_)/i.test(name),
  ),
);
const SETTINGS = [
  'user.name=Test',
  'user.email=test@example.invalid',
  'commit.gpgsign=false',
  'core.autocrlf=false',
].flatMap((setting) => ['-c', setting]);

/** A temporary repository without a remote. */
class Repository {
  readonly root = mkdtempSync(join(tmpdir(), 'pre-commit-test-'));
  readonly project = join(this.root, 'project');
  readonly temporary = join(this.root, 'temporary');

  run(program: string, args: string[], extra: Record<string, string> = {}) {
    return new Promise<{ status: number | null; output: string }>(
      (resolve, reject) => {
        const child = spawn(program, args, {
          cwd: this.project,
          env: {
            ...environment,
            TMPDIR: this.temporary,
            TEMP: this.temporary,
            TMP: this.temporary,
            ...extra,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        child.stdout.on('data', (data: Buffer) => (output += data.toString()));
        child.stderr.on('data', (data: Buffer) => (output += data.toString()));
        child.on('error', reject);
        child.on('close', (status) => resolve({ status, output }));
      },
    );
  }
  async git(...args: string[]) {
    const { status, output } = await this.run('git', [...SETTINGS, ...args]);
    if (status !== 0) throw new Error(output);
    return output.trim();
  }
  write(path: string, content: string | Uint8Array) {
    mkdirSync(dirname(join(this.project, path)), { recursive: true });
    writeFileSync(join(this.project, path), content);
  }
  async stage(path: string, content: string | Uint8Array) {
    this.write(path, content);
    await this.git('add', '--force', '--', path);
  }
  check(extra: Record<string, string> = {}, command = FAKE) {
    return this.run(process.execPath, [CLI, ...command], extra);
  }
  async create() {
    mkdirSync(this.project);
    mkdirSync(this.temporary);
    await this.git('init', '--quiet', '--initial-branch=main', '--template=');
    this.write(
      'eslint.config.mjs',
      "export default [{ rules: { 'no-var': 1 } }];\n",
    );
    this.write('.prettierrc.json', '{ "singleQuote": true }\n');
    await this.git('add', '--all');
    await this.git('commit', '--quiet', '--message', 'start');
    await this.git('switch', '--quiet', '--create', 'feat/x');
  }
}

const it = base.extend<{ repo: Repository }>({
  // Vitest needs the empty pattern to see which fixtures this one uses.
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use) => {
    const repo = new Repository();
    await repo.create();
    await use(repo);
    // Holds for every test below: no copy of a file is left behind.
    const leftovers = readdirSync(repo.temporary);
    rmSync(repo.root, { recursive: true, force: true, maxRetries: 3 });
    expect(leftovers).toEqual([]);
  },
});

// These tests start many programs, which takes time on a busy computer.
const options = { timeout: 60_000 };

describe.concurrent('pre-commit check', options, () => {
  it('accepts clean files', async ({ repo }) => {
    await repo.stage('a.js', "console.log('a');\n");
    await repo.stage('b.md', '# Title\n');
    await repo.stage('image.png', new Uint8Array([0x89, 0x50, 0xff, 0x00]));
    expect(await repo.check()).toEqual({ status: 0, output: '' });
  });

  it('judges the staged content, not the working file', async ({ repo }) => {
    await repo.stage('a.js', 'var a = "x"\n');
    repo.write('a.js', "console.log('fixed later');\n");
    const { status, output } = await repo.check();
    expect(status).toBe(1);
    expect(output).toContain('"a.js" is not formatted.');
    expect(output).toContain('"a.js", line 1: ESLint no-var');

    await repo.git('add', 'a.js');
    repo.write('a.js', 'var broken = "');
    expect((await repo.check()).status).toBe(0);
  });

  it('checks the prepared index of a partial commit', async ({ repo }) => {
    await repo.stage('a.js', "console.log('a');\n");
    const index = join(repo.root, 'other-index');
    copyFileSync(join(repo.project, '.git', 'index'), index);
    await repo.stage('a.js', 'var a\n');
    expect((await repo.check()).status).toBe(1);
    expect((await repo.check({ GIT_INDEX_FILE: index })).status).toBe(0);
  });

  it('finds a secret without showing it', async ({ repo }) => {
    await repo.stage('package-lock.json', `{\n  "token": "${TOKEN}"\n}\n`);
    const { status, output } = await repo.check();
    expect(status).toBe(1);
    expect(output).toContain('"package-lock.json", line 2: possible secret');
    expect(output).not.toContain(TOKEN);
  });

  it.for([
    '.env',
    'a/.env.local',
    'secrets/a.txt',
    'key.pem',
    '.claude/settings.local.json',
    'CLAUDE.local.md',
    'node_modules/a/index.js',
    'dist/index.html',
    'build/report.md',
    '.tools/gitleaks/gitleaks',
  ])('refuses the file %s', async (path, { repo }) => {
    await repo.stage(path, 'x\n');
    const { status, output } = await repo.check();
    expect(status).toBe(1);
    expect(output).toContain(JSON.stringify(path));
  });

  it('accepts .env.example', async ({ repo }) => {
    await repo.stage('.env.example', 'NAME=\n');
    expect((await repo.check()).status).toBe(0);
  });

  it.for(['120000', '160000'])(
    'refuses the file mode %s',
    async (mode, { repo }) => {
      const id =
        mode === '160000'
          ? await repo.git('rev-parse', 'HEAD')
          : await repo.git('rev-parse', 'HEAD:.prettierrc.json');
      await repo.git(
        'update-index',
        '--add',
        '--cacheinfo',
        `${mode},${id},link`,
      );
      const { status, output } = await repo.check();
      expect(status).toBe(1);
      expect(output).toContain('"link" is a link or a submodule');
    },
  );

  it('refuses text that is not UTF-8', async ({ repo }) => {
    await repo.stage('a.js', new Uint8Array([0x2f, 0x2f, 0xff, 0x0a]));
    expect((await repo.check()).status).toBe(1);
  });

  it('refuses commits on main or without a branch', async ({ repo }) => {
    await repo.git('switch', '--quiet', 'main');
    await repo.stage('b.md', '# Title\n');
    expect((await repo.check()).status).toBe(1);
    await repo.git('switch', '--quiet', '--detach');
    expect((await repo.check()).status).toBe(1);
  });

  it('accepts a deletion', async ({ repo }) => {
    await repo.git('rm', '--quiet', 'eslint.config.mjs');
    expect(await repo.check()).toEqual({ status: 0, output: '' });
  });

  it.for([
    'crash',
    'blind',
    'skipped bytes',
    'invalid report',
    'no report',
    'no byte count',
    'partial scan',
  ])('has no result if Gitleaks fails: %s', async (fault, { repo }) => {
    await repo.stage('b.md', '# Title\n');
    expect((await repo.check({ FAKE_FAULT: fault })).status).toBe(2);
  });

  it('needs the expected Gitleaks', async ({ repo }) => {
    await repo.stage('b.md', '# Title\n');
    expect((await repo.check({ FAKE_VERSION: '8.0.0' })).status).toBe(2);
    expect((await repo.check({}, [join(repo.root, 'missing')])).status).toBe(2);
    // Without an argument, it looks in .tools/gitleaks.
    expect((await repo.check({}, [])).status).toBe(2);
    expect(readFileSync(pathOf('.github/workflows/ci.yml'), 'utf8')).toContain(
      `GITLEAKS_VERSION: '${GITLEAKS_VERSION}'`,
    );
  });

  it('has no result outside a repository', async ({ repo }) => {
    rmSync(join(repo.project, '.git'), { recursive: true, force: true });
    expect(
      (await repo.check({ GIT_CEILING_DIRECTORIES: repo.root })).status,
    ).toBe(2);
  });
});

describe.concurrent('Git hook', options, () => {
  const HOOK = pathOf('.githooks/pre-commit');
  const commitWith = async (repo: Repository, cli: string) => {
    mkdirSync(join(repo.project, '.githooks'));
    copyFileSync(HOOK, join(repo.project, '.githooks', 'pre-commit'));
    chmodSync(join(repo.project, '.githooks', 'pre-commit'), 0o755);
    repo.write('tools/pre-commit/cli.ts', cli);
    await repo.stage('b.md', '# Title\n');
    const hooks = ['-c', 'core.hooksPath=.githooks'];
    return repo.run('git', [...SETTINGS, ...hooks, 'commit', '-m', 'x']);
  };

  it('lets Git commit only after exit code 0', async ({ repo }) => {
    expect((await commitWith(repo, 'process.exitCode = 0;\n')).status).toBe(0);
    expect(await repo.git('log', '--format=%s', '-1')).toBe('x');
  });

  it.for(['process.exitCode = 1;', 'process.exitCode = 2;', 'syntax error'])(
    'stops the commit: %s',
    async (cli, { repo }) => {
      expect((await commitWith(repo, cli)).status).not.toBe(0);
      expect(await repo.git('log', '--format=%s', '-1')).toBe('start');
    },
  );

  it('uses line endings that every shell understands', () => {
    expect(existsSync(HOOK)).toBe(true);
    expect(readFileSync(HOOK, 'utf8')).toMatch(/^#!\/bin\/sh\n[^\r]*\n$/);
  });
});
