/** PreToolUse guard for MCP tools. */
import { runGuard } from './hook.ts';
import { judgeMcpTool } from './mcp-tools.ts';

runGuard(judgeMcpTool);
