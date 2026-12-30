/** PreToolUse guard for shell commands: Bash, PowerShell and Monitor. */
import { runGuard } from './hook.ts';
import { judgeShellTool } from './shell-tools.ts';

runGuard(judgeShellTool);
