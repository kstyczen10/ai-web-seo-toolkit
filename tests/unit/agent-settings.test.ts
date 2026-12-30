import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  REVIEWED_PROGRAMS,
  REVIEWED_SCRIPTS,
} from '../../tools/agent-guards/command-policy.ts';
import type { ToolCall } from '../../tools/agent-guards/hook.ts';
import { REVIEWED_TOOLS } from '../../tools/agent-guards/mcp-tools.ts';
import { isProtected } from '../../tools/agent-guards/path-policy.ts';
import { judgeShellTool } from '../../tools/agent-guards/shell-tools.ts';

const project = fileURLToPath(new URL('../../', import.meta.url));

interface Hook {
  matcher: string;
  hooks: Record<string, unknown>[];
}
interface Settings {
  permissions: Record<'allow' | 'ask' | 'deny', string[]> &
    Record<string, unknown>;
  hooks: Record<string, Hook[]>;
  [name: string]: unknown;
}
const settings = JSON.parse(
  readFileSync(`${project}.claude/settings.json`, 'utf8'),
) as Settings;
const { allow, ask, deny } = settings.permissions;

/** Splits "Bash(git status *)" into the tool and an example command. */
function shellRules(rules: string[]) {
  return rules.flatMap((rule) => {
    const [, tool, pattern] = /^(Bash|PowerShell)\((.*)\)$/.exec(rule) ?? [];
    return tool && pattern
      ? [{ rule, tool, command: pattern.replace(/ \*$/, ' x@1.0.0') }]
      : [];
  });
}
const judge = (tool: string, command: string) =>
  judgeShellTool({
    tool,
    input: { command },
    cwd: project,
    project,
  } as unknown as ToolCall).action;

describe('Claude Code project settings', () => {
  it.each([
    ['command.ts', ['Bash', 'PowerShell', 'Monitor']],
    ['path.ts', ['Read', 'Edit', 'Write', 'NotebookEdit', 'Grep', 'Glob']],
    ['mcp.ts', ['mcp__.*']],
  ])('connect %s and block if it fails', (file, tools) => {
    const connected = (settings.hooks.PreToolUse ?? []).filter(({ hooks }) =>
      JSON.stringify(hooks).includes(`/${file}"`),
    );
    expect(connected).toEqual([
      {
        matcher: tools.join('|'),
        hooks: [
          {
            type: 'command',
            command: 'node',
            args: [`\${CLAUDE_PROJECT_DIR}/tools/agent-guards/${file}`],
            timeout: 10,
            onFailure: 'block',
          },
        ],
      },
    ]);
    expect(existsSync(`${project}tools/agent-guards/${file}`)).toBe(true);
  });

  it('keep the protections switched on', () => {
    expect(settings).toMatchObject({
      permissions: { disableBypassPermissionsMode: 'disable' },
      enableAllProjectMcpServers: false,
      disableSkillShellExecution: true,
      disableAllHooks: false,
    });
    expect(settings.permissions).not.toHaveProperty('defaultMode');
    expect(settings.permissions).not.toHaveProperty('additionalDirectories');
  });

  it('allow only commands that the guard accepts', () => {
    const rules = shellRules(allow);
    expect(rules.length).toBeGreaterThan(0);
    for (const { rule, tool, command } of rules) {
      expect([rule, judge(tool, command)]).toEqual([rule, 'pass']);
    }
  });

  it('allow no other tools than the reviewed MCP tools', () => {
    const others = allow.filter((rule) => !/^(?:Bash|PowerShell)\(/.test(rule));
    expect(others.sort()).toEqual([...REVIEWED_TOOLS].sort());
  });

  it('deny only commands that the guard refuses too', () => {
    for (const { rule, tool, command } of shellRules(deny)) {
      expect([rule, judge(tool, command)]).toEqual([rule, 'refuse']);
    }
  });

  it('treat both shells alike', () => {
    for (const rules of [allow, ask, deny]) {
      const of = (tool: string) =>
        shellRules(rules)
          .filter((rule) => rule.tool === tool)
          .map(({ command }) => command);
      expect(of('Bash')).toEqual(of('PowerShell'));
    }
  });

  it('allow exactly the checks that the guard knows as reviewed', () => {
    const scripts = shellRules(allow).flatMap(
      ({ command }) => /^npm run (\S+)$/.exec(command)?.[1] ?? [],
    );
    expect(new Set(scripts)).toEqual(REVIEWED_SCRIPTS);
    for (const path of ['package.json', ...REVIEWED_PROGRAMS]) {
      expect([path, isProtected(path)]).toEqual([path, true]);
      expect([path, existsSync(project + path)]).toEqual([path, true]);
    }
  });

  it('allow only package scripts that exist', () => {
    const { scripts } = JSON.parse(
      readFileSync(`${project}package.json`, 'utf8'),
    ) as { scripts: Record<string, string> };
    for (const { command } of shellRules(allow)) {
      const [, name] = /^npm run (\S+)$/.exec(command) ?? [];
      if (name) expect(scripts).toHaveProperty([name]);
    }
  });
});
