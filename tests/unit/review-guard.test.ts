import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { judgeFileTool } from '../../tools/agent-guards/file-tools.ts';
import type { ToolCall } from '../../tools/agent-guards/hook.ts';
import { isProtected } from '../../tools/agent-guards/path-policy.ts';
import { judgeShellTool } from '../../tools/agent-guards/shell-tools.ts';

const project = mkdtempSync(join(tmpdir(), 'review-guard-'));
afterAll(() => rmSync(project, { recursive: true, force: true }));
mkdirSync(join(project, 'build/review/packet/files'), { recursive: true });
mkdirSync(join(project, 'build/review/reports/abc'), { recursive: true });
writeFileSync(join(project, 'build/review/packet/PACKET.md'), 'x');
writeFileSync(join(project, 'build/review/reports/abc/a.end.json'), '{}');
writeFileSync(join(project, 'a.md'), 'x');

const base: ToolCall = {
  tool: '',
  input: {},
  cwd: project,
  project,
  agent: undefined,
  serverSource: undefined,
};
const file = (tool: string, path: string, agent?: string) =>
  judgeFileTool({ ...base, tool, input: { file_path: path }, agent }).action;
const run = (tool: string, command: string) =>
  judgeShellTool({ ...base, tool, input: { command } }).action;

const EVIDENCE = [
  'build/review/packet/PACKET.md',
  'build/review/packet/files/new.txt',
  'build/review/reports/abc/a.end.json',
  'build/review/reports/abc/new.start.json',
  'build/review/build-id',
  'BUILD/Review/Packet/PACKET.md',
  './docs/../build/review/packet/PACKET.md',
];

describe('review evidence is written only by the review tool', () => {
  it.each(EVIDENCE)('refuses to change %s', (path) => {
    for (const tool of ['Write', 'Edit']) {
      expect(file(tool, path)).toBe('refuse');
      expect(file(tool, join(project, path))).toBe('refuse');
    }
    expect(run('Bash', `echo x > ${path}`)).toBe('refuse');
    expect(run('Bash', `cp a.md ${path}`)).toBe('refuse');
    expect(run('PowerShell', `Copy-Item a.md ${path}`)).toBe('refuse');
    expect(run('PowerShell', `Set-Content ${path} x`)).toBe('refuse');
  });

  it('refuses to move the whole folder', () => {
    expect(run('Bash', 'mv build/review build/old')).toBe('refuse');
    expect(run('PowerShell', 'Move-Item build/review build/old')).toBe(
      'refuse',
    );
  });

  it('leaves reading, decisions and other build files as before', () => {
    expect(file('Read', 'build/review/packet/PACKET.md')).toBe('pass');
    expect(file('Read', 'build/review/reports/abc/a.end.json')).toBe('pass');
    expect(file('Write', 'build/review/decisions.json')).toBe('pass');
    expect(file('Write', 'build/other.txt')).toBe('pass');
    expect(file('Write', 'build/reviews.txt')).toBe('pass');
  });

  it('reviewers read the packet, but not reports or decisions', () => {
    const agent = 'qa-reviewer';
    expect(file('Read', 'build/review/packet/PACKET.md', agent)).toBe('pass');
    for (const path of [
      'build/review/reports/abc/a.end.json',
      'build/review/decisions.json',
      'a.md',
    ]) {
      expect(file('Read', path, agent)).toBe('refuse');
    }
    expect(file('Write', 'build/review/decisions.json', agent)).toBe('refuse');
  });

  it('the review tool and the agents are protected files', () => {
    for (const path of [
      'tools/review-packet/check.ts',
      '.claude/agents/code-reviewer.md',
      '.claude/skills/review-change/SKILL.md',
    ]) {
      expect([path, isProtected(path)]).toEqual([path, true]);
      expect(file('Write', path)).toBe('ask');
    }
  });

  it('starting the review tool still needs the owner', () => {
    for (const command of ['build --criteria a.md', 'check']) {
      const text = `node tools/review-packet/cli.ts ${command}`;
      expect(run('Bash', text)).toBe('ask');
      expect(run('PowerShell', text)).toBe('ask');
    }
  });
});
