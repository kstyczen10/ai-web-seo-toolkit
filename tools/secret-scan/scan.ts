/**
 * Scans every file version in the Git history with Gitleaks (docs/adr/0006).
 *
 * `gitleaks git` skips files by name, for example package-lock.json, and by
 * type. Here, each distinct file content (Git blob) is exported once, under a
 * name made only from its Git identifier, so no such rule applies.
 */
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The scan did not finish or cannot be trusted. Never contains file content. */
export class ScanError extends Error {}

export interface Finding {
  rule: string;
  blob: string;
  /** One of the paths that had this content. */
  path: string;
  line: number;
}

export interface ScanResult {
  blobs: number;
  bytes: number;
  findings: Finding[];
}

export interface Blob {
  id: string;
  size: number;
  path: string;
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/**
 * First line of each exported file. Gitleaks skips files whose first bytes look
 * like a binary format, and it skips empty files.
 */
const HEADER = Buffer.from('exported git blob\n');
/** Gitleaks uses 1 and 126 for its own errors, so leaks get another code. */
const LEAK_EXIT_CODE = 77;
const MEBIBYTE = 1024 * 1024;
const GROUP_BYTES = 32 * MEBIBYTE;
const TIMEOUT_MS = 180_000;

/** Without settings that point Git elsewhere or weaken Gitleaks. */
export function cleanEnvironment(): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(?:GIT_|GITLEAKS_)/i.test(name),
  );
  return { ...Object.fromEntries(kept), GIT_NO_LAZY_FETCH: '1' };
}

function git(
  args: string[],
  input: string | Buffer = '',
  maxBuffer = 256 * MEBIBYTE,
  environment: NodeJS.ProcessEnv = {},
): Buffer {
  const result = spawnSync('git', ['--no-replace-objects', ...args], {
    input,
    maxBuffer,
    timeout: TIMEOUT_MS,
    env: { ...cleanEnvironment(), ...environment },
  });
  if (result.error || result.status !== 0) {
    const command = args.find((arg) => /^[a-z]/.test(arg)) ?? 'command';
    throw new ScanError(`git ${command} failed`);
  }
  return result.stdout;
}

const text = (output: Buffer) => output.toString('utf8').trim();

/** Lists every distinct file content that any ref or HEAD can reach. */
function listBlobs(gitDir: string): Blob[] {
  const repository = `--git-dir=${gitDir}`;
  if (
    text(git([repository, 'rev-parse', '--is-shallow-repository'])) !== 'false'
  ) {
    throw new ScanError('the Git history is incomplete (shallow clone)');
  }
  const paths = new Map<string, string>();
  const objects = text(git([repository, 'rev-list', '--objects', '--all']));
  for (const line of objects.split('\n')) {
    const [id = '', ...path] = line.split(' ');
    if (!OBJECT_ID.test(id)) throw new ScanError('unexpected list of objects');
    if (!paths.has(id)) paths.set(id, path.join(' '));
  }
  const details = text(
    git(
      [repository, 'cat-file', '--batch-check'],
      [...paths.keys()].join('\n'),
    ),
  ).split('\n');
  if (details.length !== paths.size) {
    throw new ScanError('Git did not describe every object');
  }
  const blobs: Blob[] = [];
  for (const line of details) {
    const [id = '', type = '', size = ''] = line.split(' ');
    const path = paths.get(id);
    if (path === undefined || !/^\d+$/.test(size)) {
      throw new ScanError('a Git object is missing');
    }
    if (type === 'blob') blobs.push({ id, size: Number(size), path });
  }
  if (blobs.length === 0) throw new ScanError('the history contains no files');
  return blobs;
}

/** Splits the list so that a large history does not fill the memory. */
function groupBySize(blobs: Blob[]): Blob[][] {
  const groups: Blob[][] = [];
  let bytes = Infinity;
  for (const blob of blobs) {
    if (bytes + blob.size > GROUP_BYTES) {
      groups.push([]);
      bytes = 0;
    }
    groups.at(-1)?.push(blob);
    bytes += blob.size;
  }
  return groups;
}

function exportBlobs(gitDir: string, blobs: Blob[], folder: string): number {
  let written = 0;
  for (const group of groupBySize(blobs)) {
    const size = group.reduce((sum, blob) => sum + blob.size + 128, 0);
    const output = git(
      [`--git-dir=${gitDir}`, 'cat-file', '--batch'],
      group.map((blob) => blob.id).join('\n'),
      size + MEBIBYTE,
    );
    let offset = 0;
    for (const blob of group) {
      const head = Buffer.from(`${blob.id} blob ${blob.size}\n`);
      const start = offset + head.length;
      const end = start + blob.size;
      if (
        !output.subarray(offset, start).equals(head) ||
        output[end] !== 0x0a // Git ends each object with a line feed.
      ) {
        throw new ScanError('Git returned unexpected file content');
      }
      const content = Buffer.concat([HEADER, output.subarray(start, end)]);
      writeFileSync(join(folder, `${blob.id}.txt`), content, {
        flag: 'wx',
        mode: 0o600,
      });
      written += content.length;
      offset = end + 1;
    }
    if (offset !== output.length) {
      throw new ScanError('Git returned unexpected file content');
    }
  }
  return written;
}

function readFindings(reportPath: string, blobs: Blob[]): Finding[] {
  let report: unknown;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch {
    throw new ScanError('Gitleaks wrote no valid report');
  }
  if (!Array.isArray(report)) {
    throw new ScanError('Gitleaks wrote no valid report');
  }
  const paths = new Map(blobs.map((blob) => [blob.id, blob.path]));
  return report.map((entry: Record<string, unknown> | null) => {
    const { RuleID: rule, File: file, StartLine: line } = entry ?? {};
    const blob = /([0-9a-f]+)\.txt$/.exec(String(file))?.[1] ?? '';
    const path = paths.get(blob);
    if (
      typeof rule !== 'string' ||
      typeof line !== 'number' ||
      path === undefined
    ) {
      throw new ScanError('Gitleaks reported a finding in an unknown format');
    }
    // One line less, because of the header.
    return { rule, blob, path, line: line - 1 };
  });
}

/**
 * Exports and scans the given file contents. `workFolder` must be empty; the
 * caller deletes it, because it then holds copies of the files.
 */
export function scanBlobs(
  gitDir: string,
  blobs: Blob[],
  gitleaks: readonly string[],
  workFolder: string,
): ScanResult {
  const [program, ...prefix] = gitleaks;
  if (!program) throw new ScanError('the path of Gitleaks is missing');
  const files = join(workFolder, 'files');
  const reportPath = join(workFolder, 'report.json');
  mkdirSync(files);
  const bytes = exportBlobs(gitDir, blobs, files);

  const args = [
    'dir',
    '--redact',
    '--no-banner',
    '--no-color',
    '--ignore-gitleaks-allow',
    `--exit-code=${LEAK_EXIT_CODE}`,
    '--report-format=json',
    `--report-path=${reportPath}`,
    `--gitleaks-ignore-path=${workFolder}`,
    files,
  ];
  const run = spawnSync(program, [...prefix, ...args], {
    cwd: workFolder,
    encoding: 'utf8',
    env: cleanEnvironment(),
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * MEBIBYTE,
  });
  // Its output is never printed: only the exit code and known fields are used.
  if (run.error || (run.status !== 0 && run.status !== LEAK_EXIT_CODE)) {
    throw new ScanError(`Gitleaks failed (exit code ${String(run.status)})`);
  }
  const findings = readFindings(reportPath, blobs);
  if (findings.length > 0 !== (run.status === LEAK_EXIT_CODE)) {
    throw new ScanError('the exit code and the report of Gitleaks disagree');
  }
  // Gitleaks skips files it cannot open without an error.
  const scanned = /scanned ~(\d+) bytes/.exec(run.stderr)?.[1];
  if (Number(scanned) !== bytes) {
    throw new ScanError(
      `Gitleaks read ${scanned ?? 'an unknown number of'} of ${bytes} bytes`,
    );
  }
  return { blobs: blobs.length, bytes, findings };
}

/** Scans every file version of one repository. */
export function scanHistory(
  gitDir: string,
  gitleaks: readonly string[],
  workFolder: string,
): ScanResult {
  return scanBlobs(gitDir, listBlobs(gitDir), gitleaks, workFolder);
}

function inventToken(): string {
  const characters =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const pick = () => characters[randomInt(characters.length)];
  return `ghp_${Array.from({ length: 36 }, pick).join('')}`;
}

/**
 * Proves that the scan works: an invented token, committed in a file that
 * Gitleaks normally skips and deleted in the next commit, must be found.
 */
export function runControl(
  gitleaks: readonly string[],
  workFolder: string,
): void {
  const gitDir = join(workFolder, 'control.git');
  const scanFolder = join(workFolder, 'scan');
  mkdirSync(scanFolder);
  git(['init', '--quiet', '--bare', '--template=', gitDir]);
  const run = (args: string[], input = '') =>
    text(
      git([`--git-dir=${gitDir}`, ...args], input, undefined, {
        GIT_AUTHOR_NAME: 'Control',
        GIT_AUTHOR_EMAIL: 'control@example.invalid',
        GIT_COMMITTER_NAME: 'Control',
        GIT_COMMITTER_EMAIL: 'control@example.invalid',
      }),
    );
  const blob = run(
    ['hash-object', '-w', '--stdin'],
    `${JSON.stringify({ token: inventToken() })}\n`,
  );
  const tree = run(['mktree'], `100644 blob ${blob}\tpackage-lock.json\n`);
  const added = run(['commit-tree', tree, '-m', 'add']);
  const empty = run(['mktree']);
  const deleted = run(['commit-tree', empty, '-p', added, '-m', 'delete']);
  run(['update-ref', 'refs/heads/main', deleted]);

  const { findings } = scanHistory(gitDir, gitleaks, scanFolder);
  const [finding] = findings;
  if (
    findings.length !== 1 ||
    finding?.rule !== 'github-pat' ||
    finding.blob !== blob ||
    finding.path !== 'package-lock.json' ||
    finding.line !== 1
  ) {
    throw new ScanError('the control test did not find the invented token');
  }
}

/** Resolves the Git folder, also for a linked worktree. */
export function findGitDir(folder: string): string {
  return text(git(['-C', folder, 'rev-parse', '--absolute-git-dir']));
}
