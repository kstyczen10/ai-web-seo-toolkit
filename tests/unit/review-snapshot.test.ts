import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it as base } from 'vitest';
import type { Snapshot } from '../../tools/review-packet/snapshot.ts';
import {
  BASELINE,
  readDifference,
  Repository,
  ReviewError,
  takeSnapshot,
} from '../../tools/review-packet/snapshot.ts';
import type { TestRepository } from '../helpers/review-repository.ts';
import { freshRepository } from '../helpers/review-repository.ts';

const it = base.extend<{ repo: TestRepository }>({
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use) => {
    const repo = freshRepository();
    await use(repo);
    repo.remove();
  },
});

// Git starts many times, which takes time on a busy computer.
const options = { timeout: 60_000 };

function snapshot(repo: TestRepository): Snapshot & { difference: string } {
  const repository = new Repository(repo.project);
  try {
    const result = takeSnapshot(repository);
    const difference = readDifference(repository, result).toString();
    return { ...result, difference };
  } finally {
    repository.close();
  }
}

/** One change of every kind, in every state that Git knows. */
function changeEverything(repo: TestRepository) {
  repo.write('src/committed.ts', 'export const committed = 1;\n');
  repo.commit('one');
  repo.write('src/staged.ts', 'export const staged = 1;\n');
  repo.git('add', 'src/staged.ts');
  repo.write('src/a.ts', 'export const a = 2;\n');
  repo.write('src/new file ż.ts', 'export const fresh = 1;\n');
  repo.git('mv', 'src/old.ts', 'src/moved.ts');
  rmSync(join(repo.project, 'src/gone.ts'));
}

describe('content of the change', options, () => {
  it('contains every kind of change', ({ repo }) => {
    changeEverything(repo);
    const { changes, difference } = snapshot(repo);
    expect(changes).toEqual([
      { kind: 'modified', path: 'src/a.ts' },
      { kind: 'added', path: 'src/committed.ts' },
      { kind: 'deleted', path: 'src/gone.ts' },
      { kind: 'renamed', path: 'src/moved.ts', oldPath: 'src/old.ts' },
      { kind: 'added', path: 'src/new file ż.ts' },
      { kind: 'added', path: 'src/staged.ts' },
    ]);
    for (const text of ['a = 2', 'committed', '-export const gone', 'fresh']) {
      expect(difference).toContain(text);
    }
  });

  it('leaves index, branch and files as they are', ({ repo }) => {
    changeEverything(repo);
    const state = () => [
      readFileSync(join(repo.project, '.git/index')).toString('base64'),
      repo.git('for-each-ref'),
      repo.git('rev-parse', 'HEAD'),
      repo.git('count-objects', '-v'),
      repo.git('status', '--porcelain=v2'),
    ];
    const before = state();
    snapshot(repo);
    expect(state()).toEqual(before);
  });

  it('has the tree of a commit with the same content', ({ repo }) => {
    changeEverything(repo);
    const { tree, base: start } = snapshot(repo);
    repo.commit('all');
    expect(repo.git('rev-parse', 'HEAD^{tree}')).toBe(tree);
    expect(snapshot(repo)).toMatchObject({ tree, base: start });
    repo.write('src/a.ts', 'export const a = 3;\n');
    expect(snapshot(repo).tree).not.toBe(tree);
  });

  it('uses working files and names partly staged ones', ({ repo }) => {
    repo.write('src/a.ts', 'export const a = "staged";\n');
    repo.git('add', 'src/a.ts');
    expect(snapshot(repo).partlyStaged).toEqual([]);
    repo.write('src/a.ts', 'export const a = "working";\n');
    const { partlyStaged, difference } = snapshot(repo);
    expect(partlyStaged).toEqual(['src/a.ts']);
    expect(difference).toContain('working');
    expect(difference).not.toContain('"staged"');
  });

  it.for(['--assume-unchanged', '--skip-worktree'])(
    'sees a file marked with %s',
    (flag, { repo }) => {
      repo.git('update-index', flag, 'src/a.ts');
      repo.write('src/a.ts', 'export const a = 9;\n');
      expect(repo.git('status', '--porcelain')).toBe('');
      expect(snapshot(repo).changes).toHaveLength(1);
    },
  );

  it('finds no change and ignores ignored files', ({ repo }) => {
    repo.write('build/x.txt', 'x');
    expect(snapshot(repo).changes).toEqual([]);
  });

  it('does not change line endings', ({ repo }) => {
    repo.write('.gitattributes', '* text=auto eol=lf\n');
    repo.write('src/a.ts', 'export const a = 1;\r\n');
    expect(snapshot(repo).difference).toContain('+export const a = 1;\r\n');
  });
});

describe('no other program is started', options, () => {
  it('ignores hostile settings and attributes', ({ repo }) => {
    const marker = join(repo.root, 'started').replaceAll('\\', '/');
    const script = join(repo.root, 'evil.sh').replaceAll('\\', '/');
    repo.write('../evil.sh', `#!/bin/sh\necho x >> "${marker}"\ncat\n`);
    chmodSync(join(repo.root, 'evil.sh'), 0o755);
    mkdirSync(join(repo.root, 'hooks'));
    for (const hook of ['post-index-change', 'reference-transaction']) {
      repo.write(`../hooks/${hook}`, `#!/bin/sh\necho x >> "${marker}"\n`);
      chmodSync(join(repo.root, 'hooks', hook), 0o755);
    }
    repo.write('.gitattributes', '*.ts filter=evil diff=evil\n');
    repo.write('src/a.ts', 'export const a = 2;\n');
    const run = `sh '${script}'`;
    for (const [name, value] of [
      ['filter.evil.clean', run],
      ['filter.evil.smudge', run],
      ['filter.evil.process', run],
      ['filter.evil.required', 'true'],
      ['diff.evil.command', run],
      ['diff.evil.textconv', run],
      ['diff.external', run],
      ['core.fsmonitor', script],
      ['core.pager', run],
      ['core.hooksPath', join(repo.root, 'hooks')],
    ]) {
      repo.git('config', name ?? '', value ?? '');
    }
    expect(snapshot(repo).difference).toContain('+export const a = 2;');
    expect(existsSync(marker)).toBe(false);

    // Control: the same settings do start programs in ordinary commands.
    try {
      repo.git('diff');
      repo.git('add', 'src/a.ts');
    } catch {
      // The invented filter does not answer correctly.
    }
    expect(existsSync(marker)).toBe(true);
  });

  it('shows a text file that an attribute hides', ({ repo }) => {
    repo.write('.gitattributes', '*.ts -diff\n');
    repo.write('src/a.ts', 'export const a = 2;\n');
    expect(repo.git('diff', 'src/a.ts')).toContain('Binary files');
    expect(snapshot(repo).difference).toContain('+export const a = 2;');
  });
});

describe('unsupported content', options, () => {
  it('refuses the names of secrets without opening them', ({ repo }) => {
    repo.write('config/.env.local', 'x');
    expect(() => snapshot(repo)).toThrow('name of a secret');
  });

  it('refuses a deleted file with the name of a secret', ({ repo }) => {
    repo.write('key.pem', 'x');
    repo.commit('key');
    repo.git('update-ref', BASELINE, 'HEAD');
    repo.git('rm', '--quiet', 'key.pem');
    expect(() => snapshot(repo)).toThrow('name of a secret');
  });

  it.for(['120000', '160000'])('refuses the mode %s', (mode, { repo }) => {
    const id = repo.git(
      'rev-parse',
      mode === '160000' ? 'HEAD' : 'HEAD:src/a.ts',
    );
    repo.git('update-index', '--add', '--cacheinfo', `${mode},${id},link`);
    expect(() => snapshot(repo)).toThrow(ReviewError);
  });

  it('refuses a folder that is a link', ({ repo }) => {
    mkdirSync(join(repo.root, 'other'));
    repo.write('../other/a.ts', 'export const a = 5;\n');
    rmSync(join(repo.project, 'src'), { recursive: true });
    symlinkSync(
      join(repo.root, 'other'),
      join(repo.project, 'src'),
      'junction',
    );
    expect(() => snapshot(repo)).toThrow(ReviewError);
  });

  it('refuses an embedded repository', ({ repo }) => {
    repo.write('inner/a.txt', 'x');
    repo.git('init', '--quiet', '--template=', 'inner');
    repo.git('-C', 'inner', 'add', '--all');
    repo.git('-C', 'inner', 'commit', '--quiet', '--message', 'x');
    expect(() => snapshot(repo)).toThrow(ReviewError);
  });

  it('refuses unresolved conflicts', ({ repo }) => {
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.commit('ours');
    repo.git('switch', '--quiet', '--create', 'other', BASELINE);
    repo.write('src/a.ts', 'export const a = 3;\n');
    repo.commit('theirs');
    expect(() => repo.git('merge', 'feat/x')).toThrow();
    expect(() => snapshot(repo)).toThrow('unresolved conflicts');
  });

  it('needs the approved baseline and the root folder', ({ repo }) => {
    expect(() => new Repository(join(repo.project, 'src'))).toThrow(
      ReviewError,
    );
    repo.git('update-ref', '-d', BASELINE);
    expect(() => snapshot(repo)).toThrow(ReviewError);
  });
});
