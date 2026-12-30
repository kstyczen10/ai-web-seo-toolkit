import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { judgeFileTool } from '../../tools/agent-guards/file-tools.ts';
import { GuardError } from '../../tools/agent-guards/hook.ts';
import { judgeMcpTool } from '../../tools/agent-guards/mcp-tools.ts';
import {
  isProtected,
  isSecret,
  patternMatchesSecret,
} from '../../tools/agent-guards/path-policy.ts';

let parent: string;
let project: string;
const isWindows = process.platform === 'win32';

beforeAll(() => {
  parent = mkdtempSync(join(tmpdir(), 'file-guard-'));
  project = join(parent, 'project');
  for (const folder of [
    'docs/adr',
    'src',
    '.git/hooks',
    '.github',
    'secrets',
    'build/review/packet/files',
  ]) {
    mkdirSync(join(project, folder), { recursive: true });
  }
  mkdirSync(join(parent, 'elsewhere'));
  for (const file of ['src/a.ts', '.env', 'secrets/token.txt', 'AGENTS.md']) {
    writeFileSync(join(project, file), 'dummy');
  }
  // Junctions need no special rights on Windows.
  const link = (target: string, name: string) =>
    symlinkSync(join(project, target), join(project, name), 'junction');
  link('secrets', 'harmless');
  link('.git', 'src/data');
  link('.github', 'src/flows');
  link('src', 'build/review/packet/link');
  symlinkSync(join(parent, 'gone'), join(project, 'broken'), 'junction');
});
afterAll(() => {
  rmSync(parent, { recursive: true, force: true });
});

function judge(
  tool: string,
  input: Record<string, unknown>,
  agent?: string,
): string {
  try {
    return judgeFileTool({
      tool,
      input,
      cwd: project,
      project,
      agent,
      serverSource: undefined,
    }).action;
  } catch (error) {
    if (error instanceof GuardError) return 'refuse';
    throw error;
  }
}
const read = (path: string) => judge('Read', { file_path: path });
const write = (path: string) => judge('Write', { file_path: path });

describe('secret files', () => {
  it.each([
    '.env',
    '.env.production',
    'a/.ENV',
    'a\\.env',
    '.env.',
    '.env ',
    'x.pem',
    'x.KEY',
    'x.pfx',
    'id_rsa',
    'id_ed25519.pub',
    'secrets/a.txt',
    '/home/me/.ssh/config',
    'C:\\Users\\me\\.aws\\credentials',
    '~/.config/gh/hosts.yml',
    'C:\\Users\\me\\AppData\\Roaming\\GitHub CLI\\hosts.yml',
    '~/.docker/config.json',
    '~/.netrc',
    '~/.git-credentials',
    '~/.claude/.credentials.json',
    '~/.npmrc',
  ])('includes %j', (path) => {
    expect(isSecret(path)).toBe(true);
  });

  it.each([
    '.env.example',
    'tooling.env',
    '.envrc.md',
    'docs/environment.md',
    'keys.ts',
    'src/secrets-policy.md',
    '.npmrc',
    'tools/secret-scan/cli.ts',
    '.',
  ])('does not include %j', (path) => {
    expect(isSecret(path)).toBe(false);
  });

  it.each(['.env*', '**/.e*', '.*', '*.pem', '**/*.{key,ts}', '{.env,x}'])(
    'finds a pattern aimed at them: %j',
    (pattern) => {
      expect(patternMatchesSecret(pattern)).toBe(true);
    },
  );
  it.each(['**/[.]env', '.en?', 'secrets/**', 'secret?/*'])(
    'finds a disguised pattern: %j',
    (pattern) => {
      expect(patternMatchesSecret(pattern)).toBe(true);
    },
  );
  it.each(['*', '**/*', '**/*.ts', '*.json', 'docs/**/*.md', 'src/*.{ts,js}'])(
    'accepts the pattern %j',
    (pattern) => {
      expect(patternMatchesSecret(pattern)).toBe(false);
    },
  );
});

describe('file guard', () => {
  it('refuses secrets, wherever they are', () => {
    expect(read(join(project, '.env'))).toBe('refuse');
    expect(read(join(parent, 'elsewhere', '.env'))).toBe('refuse');
    expect(read(join(project, 'src', '..', '.env'))).toBe('refuse');
    expect(write(join(project, '.env.local'))).toBe('refuse');
    expect(read(join(homedir(), '.npmrc'))).toBe('refuse');
    expect(read('~/.npmrc')).toBe('refuse');
  });

  it('follows links before it decides', () => {
    expect(read(join(project, 'harmless', 'token.txt'))).toBe('refuse');
    expect(write(join(project, 'src', 'data', 'config'))).toBe('refuse');
    expect(write(join(project, 'src', 'flows', 'ci.yml'))).toBe('ask');
    expect(read(join(project, 'broken', 'x'))).toBe('refuse');
  });

  it('reads ordinary files of the project', () => {
    expect(read(join(project, 'src', 'a.ts'))).toBe('pass');
    expect(read(join(project, '.git', 'HEAD'))).toBe('pass');
  });

  it('writes ordinary files of the project', () => {
    expect(write(join(project, 'src', 'new', 'b.ts'))).toBe('pass');
  });

  it('asks before it writes elsewhere', () => {
    expect(write(join(homedir(), 'notes.md'))).toBe('ask');
    expect(judge('NotebookEdit', { notebook_path: '~/x.ipynb' })).toBe('ask');
  });

  it('refuses to change Git data and personal settings', () => {
    expect(write(join(project, '.git', 'config'))).toBe('refuse');
    expect(write(join(project, '.git', 'hooks', 'new'))).toBe('refuse');
    expect(write(join(project, '.claude', 'settings.local.json'))).toBe(
      'refuse',
    );
    expect(write('~/.claude/settings.json')).toBe('refuse');
  });

  it.each([
    '.claude/settings.json',
    '.claude/agents/x.md',
    '.githooks/pre-commit',
    '.github/workflows/ci.yml',
    'tools/agent-guards/hook.ts',
    'tools/pre-commit/cli.ts',
    'tools/secret-scan/scan.ts',
    'tools/dependency-audit/cli.ts',
    'security/audit-exceptions.json',
    'src/config/indexing.ts',
    'AGENTS.md',
    'agents.md',
    'CLAUDE.md',
    'SECURITY.md',
    'package.json',
    'package-lock.json',
    '.npmrc',
    '.gitignore',
    '.mcp.json',
    'tsconfig.json',
    'eslint.config.mjs',
    'docs/indexing-policy.md',
    'docs/agent-security.md',
    'docs/adr/0003-dependency-policy.md',
  ])('asks before %s changes', (path) => {
    expect(isProtected(path)).toBe(true);
    expect(write(join(project, path))).toBe('ask');
    expect(judge('Edit', { file_path: join(project, path) })).toBe('ask');
    expect(read(join(project, path))).toBe('pass');
  });

  it('refuses network and device paths before it opens them', () => {
    expect(read('//server/share/file')).toBe('refuse');
    expect(read('\\\\server\\share\\file')).toBe('refuse');
    expect(read('\\\\?\\C:\\file')).toBe('refuse');
    expect(read('a\0b')).toBe('refuse');
  });

  it.runIf(isWindows)('refuses special Windows names', () => {
    expect(read(`${join(project, 'src', 'a.ts')}::$DATA`)).toBe('refuse');
    expect(read('C:file.txt')).toBe('refuse');
    expect(read(`${join(project, '.env')}.`)).toBe('refuse');
    expect(write(join(project, 'AGENTS.MD'))).toBe('ask');
  });

  it('refuses unknown tools and missing paths', () => {
    expect(judge('MultiEdit', { file_path: 'x' })).toBe('refuse');
    expect(judge('Read', {})).toBe('refuse');
    expect(judge('Read', { file_path: 5 })).toBe('refuse');
    expect(judge('Glob', { path: '.', pattern: 5 })).toBe('refuse');
  });

  it('checks searches', () => {
    expect(judge('Grep', { pattern: '.env' })).toBe('pass');
    expect(judge('Grep', { pattern: 'x', path: '.env' })).toBe('refuse');
    expect(judge('Grep', { pattern: 'x', glob: '.env*' })).toBe('refuse');
    expect(judge('Glob', { pattern: '**/*.ts' })).toBe('pass');
    expect(judge('Glob', { pattern: '**/*.pem' })).toBe('refuse');
    expect(judge('Glob', { pattern: '../**/*.ts' })).toBe('ask');
  });
});

describe('restricted agents', () => {
  const packet = 'build/review/packet';
  const reviewers = ['code-reviewer', 'security-reviewer', 'qa-reviewer'];

  it.each(reviewers)('%s reads only the packet', (agent) => {
    const readAs = (path: string) =>
      judge('Read', { file_path: join(project, path) }, agent);
    expect(readAs(`${packet}/files/a.ts`)).toBe('pass');
    expect(readAs('src/a.ts')).toBe('refuse');
    expect(readAs(`${packet}/../other.md`)).toBe('refuse');
    expect(readAs(`${packet}/link/a.ts`)).toBe('refuse');
    expect(readAs(`${packet}-old/a.ts`)).toBe('refuse');
  });

  it.each(reviewers)('%s searches only the packet', (agent) => {
    const search = (input: object) =>
      judge('Grep', { pattern: 'x', ...input }, agent);
    expect(search({ path: packet })).toBe('pass');
    expect(search({})).toBe('refuse');
    expect(search({ path: '.' })).toBe('refuse');
    const glob = (pattern: string) =>
      judge('Glob', { path: packet, pattern }, agent);
    expect(glob('**/*.ts')).toBe('pass');
    expect(glob('../**/*.ts')).toBe('refuse');
    expect(glob('{a,../b}/*')).toBe('refuse');
    expect(glob(join(project, '**'))).toBe('refuse');
  });

  it.each(reviewers)('%s changes nothing', (agent) => {
    const file_path = join(project, packet, 'files', 'a.ts');
    expect(judge('Write', { file_path }, agent)).toBe('refuse');
    expect(judge('Edit', { file_path }, agent)).toBe('refuse');
  });

  it('gives the research agent no files', () => {
    const file_path = join(project, 'src', 'a.ts');
    expect(judge('Read', { file_path }, 'business-researcher')).toBe('refuse');
    expect(judge('Glob', { pattern: '*' }, 'business-researcher')).toBe(
      'refuse',
    );
  });
});

describe('MCP guard', () => {
  const judgeMcp = (tool: string, serverSource: string | undefined) =>
    judgeMcpTool({
      tool,
      input: {},
      cwd: project,
      project,
      agent: undefined,
      serverSource,
    }).action;

  it.each([
    'mcp__terminal__run_in_terminal',
    'mcp__ccd_pr__set_auto_merge',
    'mcp__ccd_session__start_session',
    'mcp__claude-in-chrome__navigate',
    'mcp__computer-use__type',
    'mcp__filesystem__write_file',
    'mcp__github__merge_pull_request',
    'mcp__github__get_file_contents',
    'mcp__netlify__deploy',
    'mcp__ccd_turn__update_plan2',
    'mcp__ccd_turn__UPDATE_PLAN',
    'mcp__plugin_x_ccd_turn__update_plan',
    'Read',
  ])('refuses %s', (tool) => {
    expect(judgeMcp(tool, 'sdk')).toBe('refuse');
  });

  it('accepts a reviewed tool only from the app', () => {
    expect(judgeMcp('mcp__ccd_turn__update_plan', 'sdk')).toBe('pass');
    for (const source of ['project', 'local', 'user', 'plugin', undefined]) {
      expect(judgeMcp('mcp__ccd_turn__update_plan', source)).toBe('refuse');
    }
  });
});
