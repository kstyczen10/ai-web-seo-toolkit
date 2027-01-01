/** Temporary repositories for the review tests. They have no remote. */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';
import { recordEnd, recordStart } from '../../tools/review-packet/attempts.ts';
import type { BuildOptions } from '../../tools/review-packet/packet.ts';
import {
  buildPacket,
  readPacket,
  RULES,
} from '../../tools/review-packet/packet.ts';
import type { Finding, Report } from '../../tools/review-packet/report.ts';
import { BASELINE } from '../../tools/review-packet/snapshot.ts';
import { cleanEnvironment } from '../../tools/secret-scan/scan.ts';

export const FAKE_GITLEAKS = [
  process.execPath,
  fileURLToPath(new URL('fake-gitleaks.ts', import.meta.url)),
];
/** Put together here, so that no file contains a complete token. */
export const TOKEN = ['ghp', 'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY1zA2'].join('_');
export const CRITERIA = 'specs/001-a/spec.md';
export const REVIEWER_NAMES = [
  'code-reviewer',
  'security-reviewer',
  'qa-reviewer',
];

export class TestRepository {
  readonly root: string;
  readonly project: string;

  /** Creates the approved baseline, or copies another repository. */
  constructor(source?: TestRepository) {
    // The real path, because Windows can report a short name of the folder.
    this.root = realpathSync.native(
      mkdtempSync(join(tmpdir(), 'review-test-')),
    );
    this.project = join(this.root, 'project');
    if (source) {
      cpSync(source.project, this.project, { recursive: true });
      return;
    }
    mkdirSync(this.project);
    this.git('init', '--quiet', '--initial-branch=main', '--template=');
    for (const path of RULES) this.write(path, `# Rule\n\n${path}\n`);
    this.write(CRITERIA, '# Spec\n\n- AC-1: At least 50 characters.\n');
    this.write('.gitignore', 'build/\n');
    this.write('src/a.ts', 'export const a = 1;\n');
    this.write('src/old.ts', 'export const old = "a long enough line";\n');
    this.write('src/gone.ts', 'export const gone = true;\n');
    this.commit('baseline');
    this.git('update-ref', BASELINE, 'HEAD');
    this.git('switch', '--quiet', '--create', 'feat/x');
  }

  remove() {
    rmSync(this.root, { recursive: true, force: true, maxRetries: 3 });
  }
  git(...args: string[]): string {
    const settings = [
      ...['user.name=Test', 'user.email=test@example.invalid'],
      ...['commit.gpgsign=false', 'core.autocrlf=false'],
    ].flatMap((setting) => ['-c', setting]);
    const { status, stdout, stderr } = spawnSync(
      'git',
      [...settings, ...args],
      { cwd: this.project, env: cleanEnvironment(), encoding: 'utf8' },
    );
    if (status !== 0) throw new Error(`git ${args[0]}: ${stderr}`);
    return stdout.trim();
  }
  write(path: string, content: string | Uint8Array) {
    mkdirSync(dirname(join(this.project, path)), { recursive: true });
    writeFileSync(join(this.project, path), content);
  }
  read(path: string) {
    return readFileSync(join(this.project, path), 'utf8');
  }
  commit(message: string) {
    this.git('add', '--all');
    this.git('commit', '--quiet', '--message', message);
  }
  build(options: Partial<BuildOptions> = {}) {
    return buildPacket({
      project: this.project,
      criteria: CRITERIA,
      gitleaks: FAKE_GITLEAKS,
      runChecks: () => [{ name: 'lint', passed: true }],
      ...options,
    });
  }
  packet() {
    return readPacket(this.project);
  }

  start(reviewer: string, attempt: string) {
    return recordStart(this.project, {
      ...{ event: 'SubagentStart', reviewer, attempt, message: undefined },
    });
  }
  end(reviewer: string, attempt: string, message: string | undefined) {
    recordEnd(this.project, {
      ...{ event: 'SubagentStop', reviewer, attempt, message },
    });
  }
  report(reviewer: string, attempt: string, changes: Partial<Report> = {}) {
    const { id, manifest } = this.packet();
    return {
      ...{ version: 1 as const, packetId: id, reviewer, attempt },
      reviewed: manifest.changes.map(({ path }) => path),
      ...{ notReviewed: [], findings: [], verdict: 'no-blocking-findings' },
      ...changes,
    } as Report;
  }
  /** A complete attempt with a valid report. */
  review(reviewer: string, attempt: string, changes: Partial<Report> = {}) {
    this.start(reviewer, attempt);
    const report = this.report(reviewer, attempt, changes);
    this.end(reviewer, attempt, JSON.stringify(report));
  }
  decide(findings: object[], criteria: object | null = null) {
    this.write(
      'build/review/decisions.json',
      JSON.stringify({ version: 1, findings, criteria }),
    );
  }
}

let template: TestRepository | undefined;
afterAll(() => template?.remove());

/** A copy of one prepared baseline, which is faster than a new one. */
export function freshRepository(): TestRepository {
  template ??= new TestRepository();
  return new TestRepository(template);
}

export const finding = (changes: object = {}) =>
  ({
    ...{ id: 'C-1', severity: 'low', category: 'style', path: 'src/a.ts' },
    ...{ line: 1, evidence: { kind: 'quote', text: 'export const a' } },
    ...{ recommendation: 'Change it.', verification: 'verified' },
    ...changes,
  }) as Finding;
