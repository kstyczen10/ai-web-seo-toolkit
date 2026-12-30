/**
 * Decides about MCP tools. Everything is refused, except the exact tools
 * below. They only show something in the desktop app or read its state. An
 * addition needs the owner's approval (docs/agent-security.md).
 */
import type { Decision, ToolCall } from './hook.ts';
import { isResearcher, isReviewer, PASS, refuse } from './hook.ts';

export const REVIEWED_TOOLS = new Set([
  'mcp__ccd_turn__update_plan',
  'mcp__ccd_view__show_pane',
  'mcp__ccd_view__get_layout',
  'mcp__ccd_pr__get_status',
]);
/** The app itself provides the server. A project or user cannot use this name. */
const APP_SOURCE = 'sdk';

export function judgeMcpTool(call: ToolCall): Decision {
  const { tool, serverSource, agent } = call;
  if (isReviewer(agent) || isResearcher(agent)) {
    return refuse('this agent may not use MCP tools');
  }
  if (!REVIEWED_TOOLS.has(tool)) {
    return refuse('MCP tools are refused unless the owner approved the tool');
  }
  return serverSource === APP_SOURCE
    ? PASS
    : refuse(
        `the origin of this MCP server is not trusted (${JSON.stringify(serverSource ?? 'unknown')})`,
      );
}
