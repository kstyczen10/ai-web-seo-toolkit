/** Reads the content that the next commit will contain, not the working files. */
import { spawnSync } from 'node:child_process';
import type { Blob } from '../secret-scan/scan.ts';
import { cleanEnvironment } from '../secret-scan/scan.ts';

/** The check has no reliable result. Never contains file content. */
export class CheckError extends Error {}

export interface StagedFile extends Blob {
  mode: string;
}

const MAX_BUFFER = 256 * 1024 * 1024;

function git(args: string[], isOptional = false): Buffer | undefined {
  // For `git commit <path>` and `git commit -a`, Git prepares another index.
  const { GIT_INDEX_FILE: index } = process.env;
  const { error, status, stdout } = spawnSync(
    'git',
    ['--no-replace-objects', ...args],
    {
      env: {
        ...cleanEnvironment(),
        ...(index === undefined ? {} : { GIT_INDEX_FILE: index }),
      },
      maxBuffer: MAX_BUFFER,
    },
  );
  if (!error && status === 0) return stdout;
  if (!error && status === 1 && isOptional) return undefined;
  throw new CheckError(`git ${args[0] ?? ''} failed`);
}

/** Undefined if no branch is checked out. */
export function currentBranch(): string | undefined {
  return git(['symbolic-ref', '--quiet', 'HEAD'], true)
    ?.toString('utf8')
    .trim()
    .replace(/^refs\/heads\//, '');
}

/** Lists added and changed files. Deleted files have no content to check. */
export function listStagedFiles(): StagedFile[] {
  const options = ['--cached', '--raw', '-z', '--no-abbrev', '--no-renames'];
  const output = git(['diff', ...options, '--no-ext-diff']) ?? Buffer.alloc(0);
  let entries: string[];
  try {
    entries = new TextDecoder('utf-8', { fatal: true })
      .decode(output)
      .split('\0');
  } catch {
    throw new CheckError('a file name is not valid UTF-8');
  }
  if (entries.pop() !== '') throw new CheckError('unexpected list of files');
  const files: Omit<StagedFile, 'size'>[] = [];
  for (let index = 0; index < entries.length; index += 2) {
    const fields = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) ([A-Z])$/.exec(
      entries[index] ?? '',
    );
    const [, mode = '', id = '', status = ''] = fields ?? [];
    const path = entries[index + 1];
    if (!fields || !path || !/^[ADMT]$/.test(status)) {
      throw new CheckError('a file has an unresolved or unknown state');
    }
    if (status !== 'D') files.push({ id, mode, path });
  }
  return files.map((file) => ({
    ...file,
    // A submodule is a commit of another repository, without content here.
    size:
      file.mode === '160000'
        ? 0
        : Number(git(['cat-file', '-s', file.id])?.toString('utf8')),
  }));
}

export function readStaged(file: StagedFile): Buffer {
  const content = git(['cat-file', 'blob', file.id]);
  if (content?.length !== file.size) {
    throw new CheckError('Git returned unexpected file content');
  }
  return content;
}
