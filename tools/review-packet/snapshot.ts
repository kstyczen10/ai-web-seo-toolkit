/**
 * Fixes the exact content of a change as a Git tree (docs/adr/0010): commits,
 * staged, unstaged and new files together, compared with the merge base.
 *
 * Working files are read by Node.js and stored without Git filters. All Git
 * writes go to a temporary index and object folder, so the real index, branches
 * and files stay as they are.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { isSecret } from '../agent-guards/path-policy.ts';
import { cleanEnvironment } from '../secret-scan/scan.ts';

/** There is no reliable result. The message never contains file content. */
export class ReviewError extends Error {}

/** The approved baseline. It is only read, never fetched. */
export const BASELINE = 'refs/remotes/origin/main';

const MAX_BUFFER = 256 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

export interface Change {
  kind: 'added' | 'modified' | 'deleted' | 'renamed';
  path: string;
  /** Only for a renamed file. */
  oldPath?: string;
}

interface Entry {
  mode: string;
  id: string;
}
type Entries = Map<string, Entry>;

export interface Snapshot {
  /** Merge base with the baseline. */
  base: string;
  /** Git tree of the change. A commit of the same content has the same tree. */
  tree: string;
  changes: Change[];
  /** Files whose staged content differs from the working file. */
  partlyStaged: string[];
  /** All files of the base and of the change. */
  before: Entries;
  after: Entries;
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Undefined for content that is not plain UTF-8 text, for example images. */
export function decodeText(content: Uint8Array): string | undefined {
  if (content.includes(0)) return undefined;
  try {
    return decoder.decode(content);
  } catch {
    return undefined;
  }
}

/** Git for one project, with a temporary index and object folder. */
export class Repository {
  readonly root: string;
  readonly #folder: string;
  readonly #options: string[];
  #isolated: NodeJS.ProcessEnv = {};

  constructor(project: string) {
    this.root = realpathSync.native(resolve(project));
    this.#folder = mkdtempSync(join(tmpdir(), 'review-snapshot-'));
    const hooks = join(this.#folder, 'no-hooks');
    this.#options = [
      '--no-replace-objects',
      // Settings that would start a program while files are listed or stored.
      ...['-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false'],
    ];
    try {
      mkdirSync(hooks);
      const [top = '', objects = ''] = this.text([
        ...['rev-parse', '--show-toplevel', '--git-path', 'objects'],
      ]).split(/\r?\n/);
      if (relative(realpathSync.native(top), this.root) !== '') {
        throw new ReviewError('this is not the root folder of the repository');
      }
      mkdirSync(join(this.#folder, 'objects'));
      this.#isolated = {
        GIT_INDEX_FILE: join(this.#folder, 'index'),
        GIT_OBJECT_DIRECTORY: join(this.#folder, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(this.root, objects),
      };
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    rmSync(this.#folder, { recursive: true, force: true, maxRetries: 3 });
  }

  /** `isolated` uses the temporary index and object folder. */
  run(args: string[], isolated = false, input: string | Buffer = ''): Buffer {
    const { error, status, stdout } = spawnSync(
      'git',
      [...this.#options, ...args],
      {
        cwd: this.root,
        input,
        maxBuffer: MAX_BUFFER,
        timeout: TIMEOUT_MS,
        env: {
          ...cleanEnvironment(),
          GIT_OPTIONAL_LOCKS: '0',
          ...(isolated ? this.#isolated : {}),
        },
      },
    );
    if (error || status !== 0) {
      throw new ReviewError(`git ${args[0] ?? ''} failed`);
    }
    return stdout;
  }

  text(args: string[], isolated = false, input: string | Buffer = ''): string {
    const text = decodeText(this.run(args, isolated, input));
    if (text === undefined) throw new ReviewError('Git returned invalid text');
    return text.trim();
  }

  /** Output of a command with `-z`. */
  list(args: string[], isolated = false): string[] {
    let output: string;
    try {
      output = decoder.decode(this.run(args, isolated));
    } catch (error) {
      if (error instanceof ReviewError) throw error;
      throw new ReviewError('a file name is not valid UTF-8');
    }
    const parts = output.split('\0');
    if (parts.pop() !== '') throw new ReviewError('unexpected list from Git');
    return parts;
  }

  /** Content of all given blobs, with one Git process. */
  readBlobs(ids: Iterable<string>): Map<string, Buffer> {
    const list = [...new Set(ids)];
    const contents = new Map<string, Buffer>();
    if (list.length === 0) return contents;
    const output = this.run(['cat-file', '--batch'], true, list.join('\n'));
    let offset = 0;
    for (const id of list) {
      const end = output.indexOf(0x0a, offset);
      const head = output.subarray(offset, end).toString('latin1');
      const [, size] = /^[0-9a-f]+ blob (\d+)$/.exec(head) ?? [];
      const start = end + 1;
      const next = start + Number(size);
      if (!head.startsWith(id) || output[next] !== 0x0a) {
        throw new ReviewError('Git returned unexpected file content');
      }
      contents.set(id, output.subarray(start, next));
      offset = next + 1;
    }
    return contents;
  }

  /** Stores unchanged working files, with one Git process. */
  store(files: { path: string; id: string }[]): void {
    if (files.length === 0) return;
    const ids = this.text(
      ['hash-object', '-w', '--no-filters', '--stdin-paths'],
      true,
      files.map(({ path }) => `${path}\n`).join(''),
    ).split(/\r?\n/);
    if (ids.join() !== files.map(({ id }) => id).join()) {
      throw new ReviewError('a file changed while it was read');
    }
  }
}

function parseEntries(lines: string[], expression: RegExp): Entries {
  const entries: Entries = new Map();
  for (const line of lines) {
    const [, mode = '', id = '', path = ''] = expression.exec(line) ?? [];
    if (path === '') throw new ReviewError('unexpected list from Git');
    entries.set(path, { mode, id });
  }
  return entries;
}

const listTree = (repository: Repository, commit: string) =>
  parseEntries(
    repository.list(['ls-tree', '-r', '-z', '--full-tree', commit]),
    /^(\d{6}) \w+ ([0-9a-f]+)\t([^]+)$/,
  );

function blobId(content: Buffer, length: number): string {
  return createHash(length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
}

/** Reads a normal file, or returns undefined if it does not exist. */
function readWorkingFile(root: string, path: string) {
  const full = join(root, path);
  let stats;
  try {
    stats = lstatSync(full);
  } catch (error) {
    const { code = '' } = error as NodeJS.ErrnoException;
    if (['ENOENT', 'ENOTDIR'].includes(code)) return undefined;
    throw new ReviewError('a changed file cannot be read');
  }
  if (!stats.isFile() || relative(realpathSync.native(full), full) !== '') {
    throw new ReviewError(
      'the project contains a link, a submodule or another special file',
    );
  }
  return { content: readFileSync(full), executable: (stats.mode & 0o111) > 0 };
}

function describeChanges(repository: Repository, base: string, tree: string) {
  const parts = repository.list(
    ['diff-tree', '-r', '-z', '-M', '--name-status', base, tree],
    true,
  );
  const changes: Change[] = [];
  while (parts.length > 0) {
    const status = (parts.shift() ?? '').charAt(0);
    const path = parts.shift() ?? '';
    if (path === '') throw new ReviewError('unexpected list from Git');
    if (status === 'R') {
      changes.push({
        kind: 'renamed',
        path: parts.shift() ?? '',
        oldPath: path,
      });
    } else {
      const kind = { A: 'added', M: 'modified', D: 'deleted' }[status];
      if (!kind) throw new ReviewError('a file has an unknown change type');
      changes.push({ kind: kind as Change['kind'], path });
    }
  }
  return changes;
}

/** Such a file is not opened: its old content would be in the difference. */
function checkName(path: string): void {
  if (isSecret(path)) {
    throw new ReviewError('a file in the project has the name of a secret');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\0-\x1f\x7f]/.test(path)) {
    throw new ReviewError('a file name contains a control character');
  }
}

export function takeSnapshot(repository: Repository): Snapshot {
  const { root } = repository;
  const [base = '', headId = ''] = [
    repository.text(['merge-base', 'HEAD', BASELINE]),
    repository.text(['rev-parse', 'HEAD']),
  ];
  const before = listTree(repository, base);
  const head = headId === base ? before : listTree(repository, headId);
  const stages = repository.list(['ls-files', '-z', '--stage']);
  if (stages.some((line) => /^\d+ [0-9a-f]+ [1-3]\t/.test(line))) {
    throw new ReviewError('the project has unresolved conflicts');
  }
  const index = parseEntries(stages, /^(\d{6}) ([0-9a-f]+) 0\t([^]+)$/);
  const untracked = new Set(
    repository.list(['ls-files', '-z', '--others', '--exclude-standard']),
  );

  const after: Entries = new Map(before);
  const updates: string[] = [];
  const changed: { path: string; id: string }[] = [];
  const partlyStaged: string[] = [];
  const paths = new Set([...before.keys(), ...index.keys(), ...untracked]);
  for (const path of [...paths].sort()) {
    checkName(path);
    const old = before.get(path);
    const staged = index.get(path);
    if ([old, staged].some((entry) => entry && !/^100/.test(entry.mode))) {
      throw new ReviewError('the project contains a link or a submodule');
    }
    const isListed = staged !== undefined || untracked.has(path);
    const file = isListed ? readWorkingFile(root, path) : undefined;
    if (!file) {
      if (old) updates.push(`0 ${'0'.repeat(base.length)}\t${path}`);
      if (staged && staged.id !== head.get(path)?.id) partlyStaged.push(path);
      after.delete(path);
      continue;
    }
    const id = blobId(file.content, base.length);
    // Windows has no executable files; there, the mode comes from Git.
    const executable =
      process.platform === 'win32'
        ? staged?.mode === '100755'
        : file.executable;
    const mode = executable ? '100755' : '100644';
    if (staged && staged.id !== id && staged.id !== head.get(path)?.id) {
      partlyStaged.push(path);
    }
    if (old?.id === id && old.mode === mode) continue;
    changed.push({ path, id });
    updates.push(`${mode} ${id}\t${path}`);
    after.set(path, { mode, id });
  }

  repository.store(changed);
  repository.run(['read-tree', base], true);
  repository.run(
    ['update-index', '-z', '--index-info'],
    true,
    updates.map((update) => `${update}\0`).join(''),
  );
  const tree = repository.text(['write-tree'], true);
  const changes = describeChanges(repository, base, tree);
  return { base, tree, changes, partlyStaged, before, after };
}

/**
 * The complete difference as text, except for the given paths. No external diff
 * program and no text conversion is started, and no attribute can hide a file.
 */
export function readDifference(
  repository: Repository,
  { base, tree }: Pick<Snapshot, 'base' | 'tree'>,
  excluded: readonly string[] = [],
): Buffer {
  return repository.run(
    [
      ...['diff-tree', '-r', '-p', '-M', '--full-index', '--text'],
      ...['--no-ext-diff', '--no-textconv', '--no-color'],
      ...['--src-prefix=a/', '--dst-prefix=b/', base, tree, '--'],
      ...excluded.map((path) => `:(top,exclude,literal)${path}`),
    ],
    true,
  );
}
