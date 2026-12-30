/**
 * Connects a guard to Claude Code (docs/agent-security.md).
 *
 * A guard can refuse a tool call or ask the owner. It never approves one: "pass"
 * only means that the normal permission rules decide. Every error is a refusal.
 */
import { readSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

export type Decision =
  | { action: 'pass' }
  | { action: 'ask'; reason: string }
  | { action: 'refuse'; reason: string };

export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
  /** Folder in which the tool runs. */
  cwd: string;
  /** Root folder of the project. */
  project: string;
  /** Name of the subagent, or undefined for the main session. */
  agent: string | undefined;
  /** Where the definition of an MCP server comes from. */
  serverSource: string | undefined;
  /** Folder in which Claude Code stores long results of this session. */
  results?: string | undefined;
}

/** The input cannot be judged. The message must not contain file content. */
export class GuardError extends Error {}

export const PASS: Decision = { action: 'pass' };
export const ask = (reason: string): Decision => ({ action: 'ask', reason });
export const refuse = (reason: string): Decision => ({
  action: 'refuse',
  reason,
});

/** The strictest decision wins. */
export function strictest(decisions: Iterable<Decision>): Decision {
  let result = PASS;
  for (const decision of decisions) {
    if (decision.action === 'refuse') return decision;
    if (result.action === 'pass') result = decision;
  }
  return result;
}

/** These agents see only the review packet (docs/adr/0008). */
export const REVIEWERS: ReadonlySet<string> = new Set([
  'code-reviewer',
  'security-reviewer',
  'qa-reviewer',
]);
/** This agent sees websites, so it gets no access to files or commands. */
export const RESEARCHER = 'business-researcher';

/** An agent of a plugin is called "plugin:name". */
const roleOf = (agent = '') => agent.toLowerCase().split(':').at(-1) ?? '';
export const isReviewer = (agent: string | undefined) =>
  REVIEWERS.has(roleOf(agent));
export const isResearcher = (agent: string | undefined) =>
  roleOf(agent) === RESEARCHER;

const MAX_INPUT_BYTES = 1_000_000;
/** Exit code with which Claude Code blocks the call and shows stderr. */
const EXIT_REFUSED = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireText(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new GuardError(`the field ${key} is missing or invalid`);
  }
  return value;
}

function resultsFolder(session: unknown, transcript: unknown) {
  return typeof session === 'string' &&
    typeof transcript === 'string' &&
    /^[\w-]+$/.test(session) &&
    isAbsolute(transcript) &&
    basename(transcript) === `${session}.jsonl`
    ? join(dirname(transcript), session, 'tool-results')
    : undefined;
}

export function parseEvent(
  data: Uint8Array,
  project: string | undefined,
): ToolCall {
  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new GuardError('the input is not valid JSON');
  }
  if (!isRecord(event)) throw new GuardError('the input is not an object');
  const { tool_input: input, agent_type: agent, mcp_server: server } = event;
  if (!isRecord(input)) throw new GuardError('the tool input is missing');
  if (agent !== undefined && typeof agent !== 'string') {
    throw new GuardError('the agent name is invalid');
  }
  if (!project) throw new GuardError('the project folder is unknown');
  const source = isRecord(server) ? server.source : undefined;
  return {
    tool: requireText(event, 'tool_name'),
    input,
    cwd: requireText(event, 'cwd'),
    project,
    agent,
    serverSource: typeof source === 'string' ? source : undefined,
    results: resultsFolder(event.session_id, event.transcript_path),
  };
}

function readInput(): Uint8Array {
  const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
  let length = 0;
  while (length < buffer.length) {
    let count: number;
    try {
      count = readSync(0, buffer, length, buffer.length - length, null);
    } catch (error) {
      // Windows reports the end of a pipe as an error.
      if ((error as NodeJS.ErrnoException).code === 'EOF') break;
      throw error;
    }
    if (count === 0) break;
    length += count;
  }
  if (length > MAX_INPUT_BYTES) throw new GuardError('the input is too large');
  return buffer.subarray(0, length);
}

/** Judges the tool call on standard input and reports the decision. */
export function runGuard(judge: (call: ToolCall) => Decision): void {
  let decision: Decision;
  try {
    decision = judge(parseEvent(readInput(), process.env.CLAUDE_PROJECT_DIR));
  } catch (error) {
    const reason =
      error instanceof GuardError ? error.message : 'unexpected internal error';
    decision = refuse(`the guard could not judge this call: ${reason}`);
  }
  if (decision.action === 'refuse') {
    process.exitCode = EXIT_REFUSED;
    writeSync(
      2,
      `Refused by a project guard: ${decision.reason}. Do not look for a way around this; tell the owner if the action is needed.\n`,
    );
  } else if (decision.action === 'ask') {
    writeSync(
      1,
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: `Project guard: ${decision.reason}`,
        },
      }),
    );
  }
}
