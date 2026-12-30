/** PreToolUse guard for tools that read, search or change files. */
import { judgeFileTool } from './file-tools.ts';
import { runGuard } from './hook.ts';

runGuard(judgeFileTool);
