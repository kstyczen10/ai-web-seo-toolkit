import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const GUARDS = fileURLToPath(
  new URL('../../tools/agent-guards/', import.meta.url),
);

export interface GuardRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Starts a guard like Claude Code does: JSON on standard input, no shell. */
export function runGuard(
  file: string,
  input: string | Uint8Array,
  project: string | undefined,
): Promise<GuardRun> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    if (project !== undefined) env.CLAUDE_PROJECT_DIR = project;
    const child = spawn(process.execPath, [file], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data: Buffer) => (stdout += data.toString()));
    child.stderr.on('data', (data: Buffer) => (stderr += data.toString()));
    child.on('error', reject);
    // The guard can end before it has read a very large input.
    child.stdin.on('error', () => undefined);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}
