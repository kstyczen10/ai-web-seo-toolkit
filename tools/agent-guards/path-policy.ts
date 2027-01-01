/** Decides which files are secret, protected or outside the project. */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import type { Decision } from './hook.ts';
import { ask, GuardError, PASS, refuse, strictest } from './hook.ts';

const SECRET_NAMES =
  /^(?:\.env(?:rc|[.~_-].*)?|.*\.(?:pem|key|p12|pfx|jks|keystore)|id_(?:rsa|dsa|ecdsa|ed25519).*|\.netrc|_netrc|\.git-credentials|\.pgpass|\.credentials\.json|credentials\.json)$/;
const SECRET_FOLDERS = /^(?:secrets|\.ssh|\.aws|\.azure|\.gnupg|\.kube)$/;
const SECRET_PLACES =
  /(?:^|\/)(?:proc\/[^/]+\/environ|\.config\/(?:gh|gcloud)|github cli|\.docker\/config\.json)(?:\/|$)/;

/** Lower case, forward slashes, and without endings that Windows ignores. */
function segments(path: string): string[] {
  return path
    .toLowerCase()
    .split(/[\\/]+/)
    .map((part) => (/^\.+$/.test(part) ? part : part.replace(/[. ]+$/, '')))
    .filter((part) => part !== '' && part !== '.');
}

/** Judges the text only, so it also works for words in commands. */
export function isSecret(path: string): boolean {
  const parts = segments(path);
  // The personal npm settings can contain a token; those of the project do not.
  if (parts[0] === '~' && parts.at(-1) === '.npmrc') return true;
  return parts.some(
    (part, index) =>
      SECRET_FOLDERS.test(part) ||
      (index === parts.length - 1 &&
        SECRET_NAMES.test(part) &&
        part !== '.env.example') ||
      SECRET_PLACES.test(parts.slice(index).join('/')),
  );
}

const SECRET_EXAMPLES = [
  '.env',
  '.env.local',
  'zz.pem',
  'zz.key',
  'id_rsa',
  'id_ed25519',
  'secrets',
  '.ssh',
  '.aws',
  '.netrc',
  '.git-credentials',
];

const MAX_ALTERNATIVES = 200;

/** Writes out alternatives: "*.{a,b}" becomes "*.a" and "*.b". */
function expandAlternatives(pattern: string): string[] {
  const pending = [pattern];
  const result: string[] = [];
  for (let text = pending.pop(); text !== undefined; text = pending.pop()) {
    const group = /\{([^{}]*)\}/.exec(text);
    if (!group) result.push(text);
    else {
      const before = text.slice(0, group.index);
      const after = text.slice(group.index + group[0].length);
      for (const part of (group[1] ?? '').split(',')) {
        pending.push(before + part + after);
      }
    }
    if (pending.length + result.length > MAX_ALTERNATIVES) {
      throw new GuardError('the file pattern has too many alternatives');
    }
  }
  return result;
}

/** A set such as [a-z] is treated as "any text", which refuses more. */
const WILDCARDS = /\[[^\]]*\]|[*?]+/g;

function wildcardExpression(part: string): RegExp {
  const expression = part
    .replace(WILDCARDS, '\0')
    .replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    .replaceAll('\0', '.*');
  return new RegExp(`^${expression}$`, 'is');
}

/** True if a file pattern is aimed at secrets. A plain `*` is not. */
export function patternMatchesSecret(pattern: string): boolean {
  return expandAlternatives(pattern)
    .flatMap(segments)
    .some((part) => {
      if (!/[*?[\]]/.test(part)) return isSecret(part);
      if (/^\*+$/.test(part)) return false;
      const literal = part.replace(WILDCARDS, '');
      const expression = wildcardExpression(part);
      return (
        (part.startsWith('.') || literal.length >= 2) &&
        SECRET_EXAMPLES.some((name) => expression.test(name))
      );
    });
}

/** Files that define rules, checks, dependencies or indexing. */
const PROTECTED =
  /^(?:\.claude|\.githooks|\.github|security|tools\/(?:agent-guards|pre-commit|secret-scan|dependency-audit|review-packet)|src\/config)(?:\/|$)|^(?:agents|claude|claude\.local|security|docs\/indexing-policy|docs\/agent-security|docs\/adr\/\d{4}-[^/]*)\.md$|^(?:package|package-lock|npm-shrinkwrap|tsconfig[^/]*|\.mcp)\.json$|^(?:\.npmrc|\.nvmrc|\.gitignore|\.gitattributes|\.editorconfig|\.prettierignore|tooling\.env)$|^(?:astro|eslint|prettier|vitest)\.config\.[a-z]+$/;

export function isProtected(relativePath: string): boolean {
  return PROTECTED.test(segments(relativePath).join('/'));
}

/** Only the review tool writes here. Decisions are recorded by the session. */
function isReviewEvidence(relativePath: string): boolean {
  const path = segments(relativePath).join('/');
  return /^build\/review(?:$|\/(?!decisions\.json$))/.test(path);
}

export function isInside(path: string, folder: string): boolean {
  const part = relative(folder, path);
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

const isMissing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes(
    String((error as NodeJS.ErrnoException | null)?.code),
  );

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw new GuardError('the path cannot be checked');
  }
}

/** Follows links in the part of the path that exists. */
export function followLinks(path: string): string {
  const missing: string[] = [];
  let current = path;
  while (!exists(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    missing.unshift(current.slice(parent.length).replace(/^[\\/]/, ''));
    current = parent;
  }
  try {
    return join(realpathSync.native(current), ...missing);
  } catch {
    // For example a link to a file that does not exist.
    throw new GuardError('the path cannot be resolved');
  }
}

/** Refuses text that is not an ordinary local path, before any file access. */
function checkText(path: string): void {
  if (/^[\\/]{2}|^[\\/]\?\?/.test(path)) {
    throw new GuardError('network and device paths are not supported');
  }
  if (path.includes('\0')) throw new GuardError('the path is invalid');
  if (process.platform !== 'win32') return;
  if (/^[a-z]:(?![\\/])/i.test(path)) {
    throw new GuardError('a path relative to a drive is not supported');
  }
  // "file.txt::$DATA" and similar names open the same file.
  if (path.replace(/^[a-z]:/i, '').includes(':')) {
    throw new GuardError('a colon in a path is not supported');
  }
}

/**
 * After a link, ".." means the folder of the link for some programs, and the
 * folder of its target for others.
 */
function checkParentFolders(path: string, cwd: string): void {
  let current = isAbsolute(path) ? resolve(path, sep) : resolve(cwd);
  for (const part of path.split(/[\\/]+/)) {
    if (part === '..' && exists(current)) {
      if (lstatSync(current).isSymbolicLink()) {
        throw new GuardError('a parent folder after a link is ambiguous');
      }
    }
    current = resolve(current, part);
  }
}

/** The path as written and the file that it really opens. */
export function resolveForms(
  raw: string,
  cwd: string,
): [absolute: string, real: string] {
  checkText(raw);
  if (/^~[^\\/]/.test(raw)) {
    throw new GuardError('the home folder of another user is not supported');
  }
  const expanded = raw.replace(/^~/, () => homedir());
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(expanded)) {
    checkParentFolders(expanded, cwd);
  }
  const absolute = resolve(cwd, expanded);
  checkText(absolute);
  const real = followLinks(absolute);
  checkText(real);
  return [absolute, real];
}

/** Where a tool runs, and which files belong to it. */
export interface Place {
  cwd: string;
  project: string;
  results?: string | undefined;
}

/** The real path below a trusted folder, or undefined if it uses a link. */
export function withoutLinks(
  trusted: string,
  ...names: string[]
): string | undefined {
  const path = join(followLinks(resolve(trusted)), ...names);
  return relative(path, followLinks(path)) === '' ? path : undefined;
}

export function isInProject(path: string, { project }: Place): boolean {
  return isInside(followLinks(resolve(path)), followLinks(resolve(project)));
}

/** The only place outside the project that is read without a question. */
function isStoredResult(path: string, { results }: Place): boolean {
  if (results === undefined) return false;
  const session = dirname(results);
  const real = withoutLinks(
    dirname(session),
    basename(session),
    basename(results),
  );
  return (
    real !== undefined && (isInside(path, results) || isInside(path, real))
  );
}

export type Access = 'read' | 'write';

export function judgePath(raw: string, access: Access, place: Place): Decision {
  if (isSecret(raw)) return refuse('this path holds secrets');
  const project = resolve(place.project);
  const roots = [project, followLinks(project)];
  return strictest(
    resolveForms(raw, place.cwd).map((path): Decision => {
      if (isSecret(path)) return refuse('this path holds secrets');
      const parts = segments(path);
      const root = roots.find((folder) => isInside(path, folder));
      if (parts.at(-1) === '.npmrc' && root === undefined) {
        return refuse('personal npm settings can hold a token');
      }
      if (access === 'read') {
        return root !== undefined || isStoredResult(path, place)
          ? PASS
          : ask('this file is outside the project');
      }
      if (parts.includes('.git')) {
        return refuse('files inside .git are changed only by Git');
      }
      // Personal settings could switch the guards off.
      const settings = /^settings(?:\..*)?\.json$/.test(parts.at(-1) ?? '');
      if (
        settings &&
        parts.at(-2) === '.claude' &&
        !(root !== undefined && parts.at(-1) === 'settings.json')
      ) {
        return refuse('personal Claude Code settings belong to the owner');
      }
      if (root === undefined) return ask('this file is outside the project');
      if (isReviewEvidence(relative(root, path))) {
        return refuse('review packets and reports are written by the tool');
      }
      return isProtected(relative(root, path))
        ? ask('this file defines rules, checks, packages or indexing')
        : PASS;
    }),
  );
}

export const hasWildcard = (path: string) => /[*?[]/.test(path);
const MAX_ENTRIES = 2000;

/** Judges every existing file that a shell could insert for a wildcard. */
export function judgeWildcard(
  raw: string,
  access: Access,
  place: Place,
  includesHidden: boolean,
): Decision {
  const name = /[^\\/]*$/.exec(raw)?.[0] ?? '';
  const folder = raw.slice(0, raw.length - name.length);
  if (hasWildcard(folder)) {
    throw new GuardError('a wildcard in a folder name is not supported');
  }
  const start = folder === '' ? '.' : folder;
  const decision = judgePath(start, 'read', place);
  if (decision.action !== 'pass') return decision;
  const [, real] = resolveForms(start, place.cwd);
  if (!exists(real)) return PASS;
  let entries: string[];
  try {
    entries = readdirSync(real);
  } catch {
    throw new GuardError('the folder of a wildcard cannot be read');
  }
  if (entries.length > MAX_ENTRIES) {
    throw new GuardError('a wildcard in a very large folder is not supported');
  }
  const expression = wildcardExpression(name);
  const skipsHidden = !includesHidden && !name.startsWith('.');
  return strictest(
    entries
      .filter((entry) => !(skipsHidden && entry.startsWith('.')))
      .filter((entry) => expression.test(entry))
      .map((entry) => judgePath(folder + entry, access, place)),
  );
}
