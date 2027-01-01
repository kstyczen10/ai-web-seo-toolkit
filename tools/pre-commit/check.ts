/** Checks of the staged files. Each returns messages without file content. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ESLint } from 'eslint';
import * as prettier from 'prettier';
import { isSecret } from '../agent-guards/path-policy.ts';
import {
  cleanEnvironment,
  findGitDir,
  runControl,
  scanBlobs,
} from '../secret-scan/scan.ts';
import type { StagedFile } from './staged.ts';
import { CheckError, readStaged } from './staged.ts';

/** The same version as in .github/workflows/ci.yml. */
export const GITLEAKS_VERSION = '8.30.1';

const GENERATED =
  /(?:^|\/)(?:node_modules|\.astro|\.tools)\/|^(?:dist|build|coverage)\//i;
const PERSONAL =
  /(?:^|\/)(?:\.claude\/settings\.local\.json|claude\.local\.md)$/i;
const REGULAR_MODES = new Set(['100644', '100755']);

/** Keeps control characters in a file name out of the terminal. */
const quote = (path: string) => JSON.stringify(path);

export function checkBranch(branch: string | undefined): string[] {
  if (branch === undefined) return ['No branch is checked out.'];
  return branch === 'main'
    ? ['Commits on main are made by pull requests.']
    : [];
}

export function checkNames(files: readonly StagedFile[]): string[] {
  return files.flatMap(({ path, mode }) => {
    const name = quote(path);
    if (isSecret(path)) return [`${name} is a file for secrets.`];
    if (GENERATED.test(path)) return [`${name} is generated or installed.`];
    if (PERSONAL.test(path)) return [`${name} is a personal setting.`];
    return REGULAR_MODES.has(mode)
      ? []
      : [`${name} is a link or a submodule, not a normal file.`];
  });
}

/** Undefined for files that are not UTF-8 text, for example images. */
function decode(content: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      content,
    );
  } catch {
    return undefined;
  }
}

async function checkFormat(name: string, text: string): Promise<string[]> {
  const path = resolve(name);
  const config = await prettier.resolveConfig(path, { editorconfig: true });
  const { ignored, inferredParser } = await prettier.getFileInfo(path, {
    ignorePath: ['.gitignore', '.prettierignore'],
    plugins: config?.plugins ?? [],
  });
  if (ignored || inferredParser === null) return [];
  try {
    const options = { ...config, filepath: path };
    if (await prettier.check(text, options)) return [];
  } catch {
    return [`${quote(name)} cannot be read by Prettier (syntax error).`];
  }
  return [`${quote(name)} is not formatted.`];
}

/** Formatting and lint rules, applied to the staged text. */
export async function checkText(
  files: readonly StagedFile[],
): Promise<string[]> {
  const eslint = new ESLint();
  const messages: string[] = [];
  for (const file of files) {
    const path = resolve(file.path);
    const text = decode(readStaged(file));
    const { inferredParser } = await prettier.getFileInfo(path);
    if (text === undefined) {
      if (inferredParser !== null) {
        messages.push(`${quote(file.path)} is not valid UTF-8 text.`);
      }
      continue;
    }
    messages.push(...(await checkFormat(file.path, text)));
    const results = await eslint.lintText(text, {
      filePath: path,
      warnIgnored: false,
    });
    for (const { ruleId, line } of results.flatMap((r) => r.messages)) {
      const rule = ruleId ?? 'syntax error';
      messages.push(`${quote(file.path)}, line ${line}: ESLint ${rule}`);
    }
  }
  return messages;
}

export function checkVersion([
  program = '',
  ...prefix
]: readonly string[]): void {
  const { error, status, stdout } = spawnSync(program, [...prefix, 'version'], {
    encoding: 'utf8',
    env: cleanEnvironment(),
    timeout: 30_000,
  });
  if (error || status !== 0) {
    throw new CheckError(
      'Gitleaks is missing or does not start (setup: docs/agent-security.md)',
    );
  }
  if (stdout.trim().replace(/^v/, '') !== GITLEAKS_VERSION) {
    throw new CheckError(`Gitleaks does not have version ${GITLEAKS_VERSION}`);
  }
}

/** Searches the staged content for secrets, after a control test. */
export function checkSecrets(
  files: readonly StagedFile[],
  gitleaks: readonly string[],
): string[] {
  checkVersion(gitleaks);
  const folder = mkdtempSync(join(tmpdir(), 'pre-commit-'));
  try {
    const control = join(folder, 'control');
    const staged = join(folder, 'staged');
    mkdirSync(control);
    mkdirSync(staged);
    runControl(gitleaks, control);
    // Two files with the same content are one Git object.
    const blobs = [...new Map(files.map((file) => [file.id, file])).values()];
    const { findings } = scanBlobs(
      findGitDir(process.cwd()),
      blobs,
      gitleaks,
      staged,
    );
    return findings.map(
      ({ rule, path, line }) =>
        `${quote(path)}, line ${line}: possible secret (${rule})`,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
