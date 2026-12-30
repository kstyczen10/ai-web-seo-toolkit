/** Decides about tools that run shell commands. */
import type { Decision, ToolCall } from './hook.ts';
import { judgeCommands } from './command-policy.ts';
import {
  ask,
  isResearcher,
  isReviewer,
  PASS,
  refuse,
  requireText,
  strictest,
} from './hook.ts';
import { isInProject } from './path-policy.ts';
import { parseShell } from './shell-parser.ts';

const DIALECTS = new Map([
  ['Bash', 'bash'],
  ['Monitor', 'bash'],
  ['PowerShell', 'powershell'],
] as const);

export function judgeShellTool(call: ToolCall): Decision {
  const dialect = DIALECTS.get(call.tool as 'Bash');
  if (!dialect) return refuse(`the tool ${call.tool} is unknown to this guard`);
  if (isReviewer(call.agent) || isResearcher(call.agent)) {
    return refuse('this agent may not run commands');
  }
  const commands = parseShell(requireText(call.input, 'command'), dialect);
  return strictest([
    judgeCommands(commands, { ...call, dialect, moved: false }),
    isInProject(call.cwd, call)
      ? PASS
      : ask('this command starts outside the project'),
  ]);
}
