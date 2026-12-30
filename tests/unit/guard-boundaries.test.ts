import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { judgeFileTool } from '../../tools/agent-guards/file-tools.ts';
import type { Decision, ToolCall } from '../../tools/agent-guards/hook.ts';
import {
  GuardError,
  parseEvent,
  RESEARCHER,
  REVIEWERS,
} from '../../tools/agent-guards/hook.ts';
import {
  judgeMcpTool,
  REVIEWED_TOOLS,
} from '../../tools/agent-guards/mcp-tools.ts';
import { judgeShellTool } from '../../tools/agent-guards/shell-tools.ts';

// Invented files only. The commands are text; no test runs one of them.
const parent = mkdtempSync(join(tmpdir(), 'guard-boundaries-'));
const project = join(parent, 'project');
const session = join(parent, 'sessions', 'abc');
afterAll(() => {
  rmSync(parent, { recursive: true, force: true });
});

function addFile(...names: string[]): void {
  const path = join(parent, ...names);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'dummy');
}
/** Junctions need no special rights on Windows. */
function addLink(name: string, target: string): void {
  const path = join(parent, name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(join(parent, target), path, 'junction');
}
for (const name of [
  'README.md',
  'a.js',
  'docs/a.md',
  'docs/b.md',
  'secrets/token.txt',
  'tools/dependency-audit/cli.ts',
  'node_modules/.bin/eslint',
  'node_modules/.bin/prettier',
  'node_modules/.bin/tsc',
  'node_modules/.bin/vitest',
  'node_modules/.bin/astro',
  'build/review/packet/a.md',
]) {
  addFile('project', name);
}
addFile('elsewhere', 'a.txt');
addFile('elsewhere', 'cli.ts');
addFile('elsewhere', 'packet', 'a.md');
addFile('sessions', 'abc', 'tool-results', 'out.txt');
addLink('project/notes', 'project/secrets');
addLink('project/inner', 'project/docs');
addFile('project', 'mixed', 'a.md');
addFile('project', 'mixed', '.env');
addLink('project/mixed/link', 'project/secrets');
addLink('project/mixed/exit', 'elsewhere');
addLink('project/outside', 'elsewhere');
addLink('project/tools/secret-scan', 'elsewhere');
addLink('project/build/review/packet/away', 'project/docs');
addLink('sessions/abc/tool-results/notes', 'project/secrets');

const base: ToolCall = {
  tool: '',
  input: {},
  cwd: project,
  project,
  agent: undefined,
  serverSource: undefined,
  results: join(session, 'tool-results'),
};

function decide(judge: () => Decision): Decision['action'] {
  try {
    return judge().action;
  } catch (error) {
    if (error instanceof GuardError) return 'refuse';
    throw error;
  }
}
const run = (tool: string, command: string, extra: Partial<ToolCall> = {}) =>
  decide(() => judgeShellTool({ ...base, ...extra, tool, input: { command } }));
const file = (tool: string, input: object, extra: Partial<ToolCall> = {}) =>
  decide(() => judgeFileTool({ ...base, ...extra, tool, input: { ...input } }));

/** One command per line. */
const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

describe.each(['Bash', 'PowerShell'])('files in %s commands', (tool) => {
  it.each(
    lines(String.raw`
      cat notes/token.txt
      cat ./docs/../notes/token.txt
      cat "notes/token.txt"
      cat README.md notes/token.txt
      cat docs/a.md,notes/token.txt
      cat notes/*
      cat note?/token.txt
      cat outside/../README.md
      cat ~other/a.txt
      head -n 1 notes/token.txt
      grep x notes/token.txt
      grep -fnotes/token.txt x
      sed -n 1p notes/token.txt
      sort notes/token.txt
      cp README.md notes/token.txt
      cp AGENTS.md notes/token.txt
      node --check notes/token.txt
      git diff --no-index notes/token.txt a
      git -C notes status
      gh pr create --title x --body-file notes/token.txt
      gh pr create --title x --body-file R*
    `),
  )('follows links to a secret: %j', (command) => {
    expect(run(tool, command)).toBe('refuse');
  });

  it.each([
    ...lines(String.raw`
      cat ../elsewhere/a.txt
      cat outside/a.txt
      cat outside/*
      cat ~/a.txt
      ls ..
      rg x ..
      cd ../elsewhere
      git diff ../elsewhere/a.txt README.md
      git diff --no-index a b
      git grep --no-index x
      git -C ../elsewhere status
      cd docs && cat a.md
      cd docs && cat a.md | head -n 5
      cd docs && cat *.md
      cd docs && cd inner && git log
      cd && git log
      cd - && git log
      npx eslint ../elsewhere
    `),
    `cat '${join(parent, 'elsewhere', 'a.txt')}'`,
  ])('asks before it reads outside the project: %j', (command) => {
    expect(run(tool, command)).toBe('ask');
  });

  it.each(
    lines(String.raw`
      cat README.md
      cat inner/a.md
      cat docs/*.md
      cat docs/../README.md
      ls docs
      cd docs && ls -la
      cd docs && git status
      git diff main..feat/x
      git log HEAD~2..HEAD docs
      git -C docs status
      git show HEAD:docs/a.md
    `),
  )('does not object to %j', (command) => {
    expect(run(tool, command)).toBe('pass');
  });

  it.each(
    lines(String.raw`
      node a.js
      node ./a.js
      node missing.js
      node outside/cli.ts
      node --env-file=tooling.env a.js
      node tools/dependency-audit/../../a.js
      node tools/dependency-audit/cli.ts a.js
      node tools/secret-scan/cli.ts
      cd docs && node tools/dependency-audit/cli.ts
      cd docs && npm run lint
      npm run other
      npm run dev
      npm test
      npm run lint -- --config a.js
      npm run lint a.js
      npm run build -- --config a.js
      npm run test:unit -- --config=a.js
      npm run test:unit -- ../elsewhere
      npx eslint --config a.js .
      npx eslint -c a.js .
      npx prettier --plugin=./a.js --check .
      npx vitest run --config a.js
      npx tsc
      npx astro build --config a.js
    `),
  )('asks before unreviewed code runs: %j', (command) => {
    expect(run(tool, command)).toBe('ask');
  });

  it.each(
    lines(String.raw`
      npm run
      npm run verify
      npm run lint
      npm run format:check
      npm run check
      npm run test:unit
      npm run test:unit -- tests/unit/a.test.ts
      npm run build
      npm run audit:deps
      node tools/dependency-audit/cli.ts
      npx prettier --check .
      npx prettier --check README.md docs
      npx eslint .
      npx astro check
      npx tsc --noEmit
      npx vitest run tests/unit/a.test.ts
    `),
  )('runs the reviewed check %j', (command) => {
    expect(run(tool, command)).toBe('pass');
  });

  // Windows allows links to single files only with special rights.
  it.runIf(process.platform !== 'win32')('follows links to files', () => {
    if (!existsSync(join(project, 'harmless.txt'))) {
      symlinkSync(
        join(project, 'secrets', 'token.txt'),
        join(project, 'harmless.txt'),
      );
    }
    expect(run(tool, 'cat harmless.txt')).toBe('refuse');
    expect(run(tool, 'git diff --no-index harmless.txt a.js')).toBe('refuse');
    expect(file('Read', { file_path: 'harmless.txt' })).toBe('refuse');
  });

  it('checks every file that a wildcard can match', () => {
    expect(run(tool, 'cat mixed/l*')).toBe('refuse');
    expect(run(tool, 'cat mixed/*')).toBe('refuse');
    expect(run(tool, 'cat mixed/[k-m]ink')).toBe('refuse');
    expect(run(tool, 'cat mixed/ex?t')).toBe('ask');
    expect(run(tool, 'cat mixed/a*')).toBe('pass');
    expect(run(tool, 'cp docs/a.md mixed/l*')).toBe('refuse');
  });

  it('asks if the reviewed program itself is behind a link', () => {
    addFile('project2', 'README.md');
    if (!existsSync(join(parent, 'project2', 'tools'))) {
      // The target is in the project, so only the link itself is wrong.
      addFile('project2', 'other', 'cli.ts');
      addLink('project2/tools/dependency-audit', 'project2/other');
    }
    const root = join(parent, 'project2');
    const command = 'node tools/dependency-audit/cli.ts';
    expect(run(tool, command, { cwd: root, project: root })).toBe('ask');
  });

  it('asks if the command starts elsewhere', () => {
    const elsewhere = { cwd: join(parent, 'elsewhere') };
    expect(run(tool, 'ls', elsewhere)).toBe('ask');
    expect(run(tool, 'cat a.txt', elsewhere)).toBe('ask');
    expect(run(tool, 'npm run lint', elsewhere)).toBe('ask');
    expect(run(tool, 'npm publish', elsewhere)).toBe('refuse');
    // Another package.json could define the same script name here.
    expect(run(tool, 'npm run lint', { cwd: join(project, 'docs') })).toBe(
      'ask',
    );
  });
});

describe('files that Bash opens', () => {
  it.each(
    lines(String.raw`
      cat < notes/token.txt
      wc -l < "notes/token.txt"
      (cat < notes/token.txt)
      cat 0< ./notes/token.txt
      cat < outside/../README.md
      echo "$(cat < notes/token.txt)"
      bash -c "cat < notes/token.txt"
    `),
  )('refuses the input %j', (command) => {
    expect(run('Bash', command)).toBe('refuse');
  });

  it.each(
    lines(String.raw`
      cat < ../elsewhere/a.txt
      cat < outside/a.txt
      cd docs && cat < a.md
      grep -rn x docs
      grep -R x docs
      rg --follow x docs
      rg -L x docs
      wc --files0-from=docs/a.md
    `),
  )('asks for %j', (command) => {
    expect(run('Bash', command)).toBe('ask');
  });

  it.each(['cat < README.md', 'cat < /dev/null', 'cat < inner/a.md'])(
    'does not object to %j',
    (command) => {
      expect(run('Bash', command)).toBe('pass');
    },
  );
});

describe('files that PowerShell opens', () => {
  it.each(
    lines(String.raw`
      Get-Content notes\token.txt
      Get-Content -Path:notes\token.txt
      Get-Content docs\a.md,notes\token.txt
      Get-Content 'notes\*'
      Get-Content '.en*'
      Select-String -Path notes\token.txt -Pattern x
      Select-String x notes\token.txt
    `),
  )('refuses %j', (command) => {
    expect(run('PowerShell', command)).toBe('refuse');
  });

  it.each(
    lines(String.raw`
      Get-ChildItem | Get-Content
      Get-ChildItem docs -Recurse | Select-String x
      Get-Item docs\a.md | Copy-Item -Destination x
    `),
  )('asks if a pipe chooses the files: %j', (command) => {
    expect(run('PowerShell', command)).toBe('ask');
  });

  it.each(
    lines(String.raw`
      Get-ChildItem docs | Select-Object -First 5
      Get-Content docs\a.md | Select-String x
      Get-Content 'docs\*.md'
    `),
  )('does not object to %j', (command) => {
    expect(run('PowerShell', command)).toBe('pass');
  });
});

describe('project boundary of the file tools', () => {
  const at = (...names: string[]) => ({ file_path: join(parent, ...names) });

  it('asks before it reads or writes outside the project', () => {
    expect(file('Read', at('elsewhere', 'a.txt'))).toBe('ask');
    expect(file('Read', at('project', 'outside', 'a.txt'))).toBe('ask');
    expect(file('Read', { file_path: '../elsewhere/a.txt' })).toBe('ask');
    expect(file('Read', { file_path: homedir() })).toBe('ask');
    expect(file('Write', at('elsewhere', 'new.txt'))).toBe('ask');
    expect(file('Write', at('project', 'outside', 'new.txt'))).toBe('ask');
    expect(file('Grep', { pattern: 'x', path: '..' })).toBe('ask');
    expect(file('Grep', { pattern: 'x' }, { cwd: parent })).toBe('ask');
    expect(file('Glob', { pattern: 'outside/*' })).toBe('ask');
    expect(file('Glob', { pattern: 'notes/*' })).toBe('refuse');
  });

  it('refuses a parent folder after a link', () => {
    expect(file('Read', { file_path: 'outside/../README.md' })).toBe('refuse');
    expect(file('Read', { file_path: 'docs/../README.md' })).toBe('pass');
  });

  it('reads the stored tool results of this session only', () => {
    const own = at('sessions', 'abc', 'tool-results', 'out.txt');
    expect(file('Read', own)).toBe('pass');
    expect(file('Write', own)).toBe('ask');
    expect(file('Read', own, { results: undefined })).toBe('ask');
    expect(file('Read', at('sessions', 'abc.jsonl'))).toBe('ask');
    expect(file('Read', at('sessions', 'xyz', 'tool-results', 'a'))).toBe(
      'ask',
    );
    const linked = at('sessions', 'abc', 'tool-results', 'notes', 'token.txt');
    expect(file('Read', linked)).toBe('refuse');
  });

  it('does not trust a results folder that is a link', () => {
    addLink('sessions/linked/tool-results', 'elsewhere');
    const results = join(parent, 'sessions', 'linked', 'tool-results');
    const input = { file_path: join(results, 'a.txt') };
    expect(file('Read', input, { results })).toBe('ask');
  });

  it('takes the results folder from the session in the event', () => {
    const results = (session_id: unknown, transcript_path: unknown) =>
      parseEvent(
        Buffer.from(
          JSON.stringify({
            session_id,
            transcript_path,
            cwd: project,
            tool_name: 'Read',
            tool_input: {},
          }),
        ),
        project,
      ).results;
    expect(results('abc', `${session}.jsonl`)).toBe(
      join(session, 'tool-results'),
    );
    expect(results('other', `${session}.jsonl`)).toBeUndefined();
    expect(results('', join(parent, '.jsonl'))).toBeUndefined();
    expect(results(undefined, undefined)).toBeUndefined();
    expect(results('abc', 'abc.jsonl')).toBeUndefined();
  });
});

describe('restricted agents', () => {
  const restricted = [...REVIEWERS, RESEARCHER];

  it.each(['build', 'build/review', 'build/review/packet'])(
    'reviewers get no packet if %s is a link',
    (link) => {
      const name = `linked-${link.replaceAll('/', '-')}`;
      const rest = 'build/review/packet'.slice(link.length);
      addFile(`target-${name}`, rest, 'a.md');
      addLink(`${name}/${link}`, `target-${name}`);
      const root = join(parent, name);
      const read = (path: string) =>
        file(
          'Read',
          { file_path: path },
          { cwd: root, project: root, agent: 'code-reviewer' },
        );
      expect(read(join(root, 'build/review/packet/a.md'))).toBe('refuse');
      expect(read(join(parent, `target-${name}`, rest, 'a.md'))).toBe('refuse');
    },
  );

  it('reviewers still read a real packet, also through a linked project', () => {
    addLink('alias', 'project');
    const packet = 'build/review/packet';
    const read = (path: string, extra: Partial<ToolCall> = {}) =>
      file('Read', { file_path: path }, { agent: 'qa-reviewer', ...extra });
    expect(read(`${packet}/a.md`)).toBe('pass');
    expect(read(`${packet}/away/a.md`)).toBe('refuse');
    const alias = join(parent, 'alias');
    expect(read(`${packet}/a.md`, { cwd: alias, project: alias })).toBe('pass');
    expect(
      file(
        'Glob',
        { path: packet, pattern: 'away/*' },
        { agent: 'qa-reviewer' },
      ),
    ).toBe('refuse');
  });

  it.each(restricted)('%s gets no MCP tool', (agent) => {
    for (const tool of REVIEWED_TOOLS) {
      const call = { ...base, tool, serverSource: 'sdk' };
      expect(judgeMcpTool(call).action).toBe('pass');
      expect(judgeMcpTool({ ...call, agent }).action).toBe('refuse');
    }
  });

  it.each(restricted)('%s cannot be renamed to get access', (agent) => {
    for (const name of [agent.toUpperCase(), `plugin:${agent}`]) {
      const extra = { agent: name };
      expect(run('Bash', 'ls', extra)).toBe('refuse');
      expect(file('Read', { file_path: 'README.md' }, extra)).toBe('refuse');
      const [tool = ''] = REVIEWED_TOOLS;
      const call = { ...base, tool, serverSource: 'sdk', agent: name };
      expect(judgeMcpTool(call).action).toBe('refuse');
    }
  });
});
