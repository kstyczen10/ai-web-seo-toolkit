import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GUARDS, runGuard } from '../helpers/guards.ts';

// These tests start the real guard programs, like Claude Code does.
// Created here, because the cases below contain it.
const project = mkdtempSync(join(tmpdir(), 'guard-hook-'));
afterAll(() => {
  rmSync(project, { recursive: true, force: true });
});

const event = (tool: string, input: object, extra: object = {}) =>
  JSON.stringify({
    session_id: 'test',
    hook_event_name: 'PreToolUse',
    cwd: project,
    tool_name: tool,
    tool_input: input,
    ...extra,
  });
const command = join(GUARDS, 'command.ts');
const path = join(GUARDS, 'path.ts');
const mcp = join(GUARDS, 'mcp.ts');

describe.concurrent('guard programs', { timeout: 60_000 }, () => {
  it.each([
    [command, event('Bash', { command: 'npm publish' })],
    [path, event('Read', { file_path: '.env' })],
    [mcp, event('mcp__terminal__run_in_terminal', { command: 'ls' })],
    [
      mcp,
      event(
        'mcp__ccd_pr__get_status',
        {},
        { agent_type: 'code-reviewer', mcp_server: { source: 'sdk' } },
      ),
    ],
  ])('refuses with exit code 2 and a reason: %s', async (file, input) => {
    const { code, stdout, stderr } = await runGuard(file, input, project);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toMatch(/^Refused by a project guard: ./);
    // Otherwise, only the input was wrong.
    expect(stderr).not.toContain('could not judge');
  });

  it.each([
    [command, event('Bash', { command: 'git status' })],
    [path, event('Read', { file_path: 'README.md' })],
    [
      mcp,
      event(
        'mcp__ccd_turn__update_plan',
        {},
        { mcp_server: { name: 'ccd_turn', source: 'sdk' } },
      ),
    ],
  ])('leaves the decision to the permissions: %s', async (file, input) => {
    expect(await runGuard(file, input, project)).toEqual({
      code: 0,
      stdout: '',
      stderr: '',
    });
  });

  it('asks the owner', async () => {
    const input = event('Bash', { command: 'git commit -m x' });
    const { code, stdout } = await runGuard(command, input, project);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
      },
    });
    expect(stdout).not.toContain('"allow"');
  });

  it('does not repeat a secret from the command', async () => {
    const input = event('Bash', { command: 'curl -H TOPSECRET x; $TOPSECRET' });
    const { code, stderr } = await runGuard(command, input, project);
    expect(code).toBe(2);
    expect(stderr).not.toContain('TOPSECRET');
  });

  const damaged: [string, string | Uint8Array][] = [
    ['nothing', ''],
    ['text', 'hello'],
    ['cut JSON', event('Bash', { command: 'ls' }).slice(0, -5)],
    ['a list', '[]'],
    ['null', 'null'],
    ['no tool', JSON.stringify({ cwd: '.', tool_input: {} })],
    ['no input', JSON.stringify({ cwd: '.', tool_name: 'Bash' })],
    ['invalid UTF-8', new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])],
    ['too much data', event('Bash', { command: `ls ${'x'.repeat(2 ** 21)}` })],
  ];
  it.each(damaged)('refuses damaged input: %s', async (_name, input) => {
    const results = await Promise.all(
      [command, path, mcp].map((file) => runGuard(file, input, project)),
    );
    expect(results.map(({ code }) => code)).toEqual([2, 2, 2]);
  });

  it('says that the input is too large', async () => {
    // Spaces after the JSON text would otherwise be harmless.
    const input = event('Bash', { command: 'ls' }) + ' '.repeat(2 ** 21);
    const { code, stderr } = await runGuard(command, input, project);
    expect(code).toBe(2);
    expect(stderr).toContain('too large');
  });

  it('refuses without a project folder', async () => {
    const input = event('Bash', { command: 'ls' });
    expect((await runGuard(command, input, undefined)).code).toBe(2);
    expect((await runGuard(command, input, '')).code).toBe(2);
  });

  it('refuses if the judgement itself fails', async () => {
    const file = join(project, 'failing.ts');
    const hook = JSON.stringify(new URL(`file:///${GUARDS}hook.ts`).href);
    writeFileSync(
      file,
      `import { runGuard } from ${hook};\nrunGuard(() => { throw new Error('defect'); });\n`,
    );
    const input = event('Bash', { command: 'ls' });
    expect((await runGuard(file, input, project)).code).toBe(2);
  });
});
