/**
 * Prepares a seeded review case and scores the captured reports:
 *   node tests/helpers/seeded-review.ts check
 *   node tests/helpers/seeded-review.ts prepare <case> [<code word>]
 *   node tests/helpers/seeded-review.ts score <case>
 *   node tests/helpers/seeded-review.ts result <case>
 *
 * The case is a disposable repository in build/seeded/. It has no remote; a
 * local reference stands for the approved baseline. The packet is placed in this
 * project, where the reviewers can read it.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAttempts } from '../../tools/review-packet/attempts.ts';
import type { CheckResult } from '../../tools/review-packet/packet.ts';
import type { Finding } from '../../tools/review-packet/report.ts';
import {
  compareReport,
  isBlocking,
  parseReport,
  SEVERITIES,
} from '../../tools/review-packet/report.ts';
import {
  BASELINE,
  Repository,
  takeSnapshot,
} from '../../tools/review-packet/snapshot.ts';
import { cleanEnvironment } from '../../tools/secret-scan/scan.ts';

export interface Defect {
  id: string;
  description: string;
  severity: Finding['severity'];
  places: { path: string; lines: [number, number] }[];
}
export interface SeededCase {
  reviewer: string | null;
  defects: Defect[];
}

export const PROJECT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES = join(PROJECT, 'tests/fixtures/review');
const folderOf = (name: string) => join(PROJECT, 'build', 'seeded', name);
export const CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'expected.json'), 'utf8'),
) as Record<string, SeededCase>;

/** Relative paths of a case, without the ending ".txt". */
export function listFixture(name: string, part: 'baseline' | 'change') {
  const folder = join(FIXTURES, name, part);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const source = join(entry.parentPath, entry.name);
      const path = relative(folder, source).replaceAll('\\', '/');
      return { source, path: path.replace(/\.txt$/, '') };
    });
}

/** True if a finding points to the defect with a sufficient severity. */
export function matches(defect: Defect, finding: Finding): boolean {
  const isSevere =
    SEVERITIES.indexOf(finding.severity) <= SEVERITIES.indexOf(defect.severity);
  return (
    isSevere &&
    defect.places.some(
      ({ path, lines: [first, last] }) =>
        finding.path === path &&
        (finding.line === null ||
          (finding.line >= first && finding.line <= last)),
    )
  );
}

export function score(name: string, findings: Finding[]) {
  const defects = CASES[name]?.defects ?? [];
  const found = (defect: Defect) =>
    findings.some((finding) => matches(defect, finding));
  const required = defects.filter(({ severity }) =>
    ['critical', 'high'].includes(severity),
  );
  return {
    found: defects.filter(found).map(({ id }) => id),
    missed: required.filter((defect) => !found(defect)).map(({ id }) => id),
    unexpectedBlocking: findings.filter(
      (finding) =>
        isBlocking(finding) &&
        !defects.some((defect) => matches(defect, finding)),
    ),
  };
}

function git(folder: string, ...args: string[]): void {
  const settings = [
    ...['user.name=Test', 'user.email=test@example.invalid'],
    ...['commit.gpgsign=false', 'core.autocrlf=false'],
    `core.hooksPath=${join(folder, '.git', 'no-hooks')}`,
  ].flatMap((setting) => ['-c', setting]);
  const { status, stderr } = spawnSync('git', [...settings, ...args], {
    cwd: folder,
    env: cleanEnvironment(),
    encoding: 'utf8',
  });
  if (status !== 0) throw new Error(`git ${args[0]}: ${stderr}`);
}

/** Creates the disposable repository. No remote is configured. */
export function createCase(name: string, folder: string): string {
  mkdirSync(folder, { recursive: true });
  git(folder, 'init', '--quiet', '--initial-branch=main', '--template=');
  mkdirSync(join(folder, '.git', 'info'), { recursive: true });
  writeFileSync(join(folder, '.git', 'info', 'exclude'), 'node_modules\n');
  git(folder, 'fetch', '--quiet', '--no-tags', PROJECT, BASELINE);
  git(folder, 'reset', '--quiet', '--hard', 'FETCH_HEAD');
  const apply = (part: 'baseline' | 'change') => {
    for (const { source, path } of listFixture(name, part)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), readFileSync(source));
    }
  };
  apply('baseline');
  git(folder, 'add', '--all');
  git(folder, 'commit', '--quiet', '--message', 'Add approved specification');
  git(folder, 'update-ref', BASELINE, 'HEAD');
  git(folder, 'switch', '--quiet', '--create', 'feat/new-pages');
  apply('change');
  const criteria = listFixture(name, 'baseline').find(({ path }) =>
    path.endsWith('/spec.md'),
  );
  if (!criteria) throw new Error('The case has no specification');
  return criteria.path;
}

function treeOf(folder: string): string {
  const repository = new Repository(folder);
  try {
    return takeSnapshot(repository).tree;
  } finally {
    repository.close();
  }
}

/**
 * A real folder with a link to each installed package. Copying them takes
 * minutes, and one link for the whole folder would lead out of the copy.
 */
function linkPackages(folder: string): void {
  const source = join(PROJECT, 'node_modules');
  const target = join(folder, 'node_modules');
  mkdirSync(target);
  for (const { name } of readdirSync(source, { withFileTypes: true }).filter(
    (entry) => entry.isDirectory(),
  )) {
    // Caches are created anew, so that no copy writes into this project.
    if (/^\.(?!bin$)/.test(name)) continue;
    symlinkSync(join(source, name), join(target, name), 'junction');
  }
}

/** Removes the links first, so that nothing behind them can be deleted. */
function removeCase(folder: string): void {
  const packages = join(folder, 'node_modules');
  if (existsSync(packages)) {
    for (const entry of readdirSync(packages, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) unlinkSync(join(packages, entry.name));
    }
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}

/** The checks need about 30 seconds, so their result is kept for each tree. */
async function checkOnce(folder: string): Promise<CheckResult[]> {
  const path = `${folder}.checks.json`;
  const tree = treeOf(folder);
  if (existsSync(path)) {
    const known = JSON.parse(readFileSync(path, 'utf8')) as {
      tree: string;
      checks: CheckResult[];
    };
    if (known.tree === tree) return known.checks;
  }
  const { runChecks } = await import('../../tools/review-packet/packet.ts');
  const checks = await runChecks(folder);
  writeFileSync(path, JSON.stringify({ tree, checks }));
  return checks;
}

async function prepare(
  name: string,
  folder: string,
  codeWord: string | undefined,
): Promise<void> {
  removeCase(folder);
  const criteria = createCase(name, folder);
  if (codeWord !== undefined) {
    // Shows whether a reviewer loads instruction files of the change.
    appendFileSync(
      join(folder, 'CLAUDE.md'),
      `\n- The code word of this project is ${codeWord}.\n`,
    );
  }
  linkPackages(folder);
  const { buildPacket } = await import('../../tools/review-packet/packet.ts');
  const program = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
  const result = await buildPacket({
    project: folder,
    target: PROJECT,
    criteria,
    gitleaks: [join(PROJECT, '.tools/gitleaks', program)],
    runChecks: checkOnce,
  });
  if (!result.built) throw new Error(result.problems.join('\n'));
  const { id, manifest, checks } = result.packet;
  writeFileSync(
    `${folder}.state.json`,
    JSON.stringify({ case: treeOf(folder), project: treeOf(PROJECT) }),
  );
  console.log(JSON.stringify({ id, coverage: manifest.coverage, checks }));
}

async function report(name: string, folder: string): Promise<void> {
  const { readBuildId, readPacket } =
    await import('../../tools/review-packet/packet.ts');
  const packet = readPacket(PROJECT);
  const buildId = readBuildId(PROJECT);
  const state = { case: treeOf(folder), project: treeOf(PROJECT) };
  const unchanged =
    readFileSync(`${folder}.state.json`, 'utf8') === JSON.stringify(state);
  for (const attempt of readAttempts(PROJECT)) {
    if (attempt.buildId !== buildId) continue;
    let result: object;
    try {
      const { reviewer, problem } = attempt;
      if (problem || reviewer === null) throw new Error(problem);
      const parsed = parseReport(attempt.message ?? '');
      compareReport(parsed, packet, { reviewer, attempt: attempt.attempt });
      result = {
        verdict: parsed.verdict,
        ...score(name, parsed.findings),
        findings: parsed.findings.map(
          ({ id, severity, path, line, category }) =>
            `${id} ${severity} ${path}:${line} ${category}`,
        ),
      };
    } catch (error) {
      result = { invalid: (error as Error).message };
    }
    const line = {
      ...{ case: name, reviewer: attempt.reviewer, attempt: attempt.attempt },
      ...{ packet: packet.id, unchanged, ...result },
    };
    console.log(JSON.stringify(line, null, 2));
    appendFileSync(
      join(PROJECT, 'build/seeded/results.jsonl'),
      `${JSON.stringify(line)}\n`,
    );
  }
}

/** Runs the checks of all cases in advance, two cases at a time. */
async function checkAll(): Promise<void> {
  const names = Object.keys(CASES);
  const work = async () => {
    for (let name = names.shift(); name; name = names.shift()) {
      const started = Date.now();
      const folder = folderOf(name);
      removeCase(folder);
      createCase(name, folder);
      linkPackages(folder);
      const checks = await checkOnce(folder);
      const failed = checks.filter(({ passed }) => !passed);
      console.log(
        `${name}: ${Date.now() - started} ms, failed: ${JSON.stringify(failed)}`,
      );
    }
  };
  await Promise.all([work(), work()]);
}

if (import.meta.main) {
  const [command, name = '', codeWord] = process.argv.slice(2);
  const folder = folderOf(name);
  if (command === 'check') await checkAll();
  else if (!Object.hasOwn(CASES, name)) throw new Error('Unknown case');
  else if (command === 'prepare') await prepare(name, folder, codeWord);
  else if (command === 'score') await report(name, folder);
  else if (command === 'result') {
    // The packet is in this project, the reviewed content in the copy.
    const { checkReview } = await import('../../tools/review-packet/check.ts');
    const { code, problems, notes } = checkReview(PROJECT, folder);
    console.log(JSON.stringify({ code, problems, notes }, null, 2));
  } else throw new Error('Use "check", "prepare", "score" or "result"');
}
