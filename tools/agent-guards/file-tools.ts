/** Decides about tools that read, search or change files. */
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Decision, ToolCall } from './hook.ts';
import {
  ask,
  isResearcher,
  isReviewer,
  PASS,
  refuse,
  requireText,
  strictest,
} from './hook.ts';
import {
  isInside,
  judgePath,
  patternMatchesSecret,
  resolveForms,
  withoutLinks,
} from './path-policy.ts';

const PACKET = ['build', 'review', 'packet'];

const TOOLS = new Map<string, { field: string; access: 'read' | 'write' }>([
  ['Read', { field: 'file_path', access: 'read' }],
  ['Edit', { field: 'file_path', access: 'write' }],
  ['Write', { field: 'file_path', access: 'write' }],
  ['NotebookEdit', { field: 'notebook_path', access: 'write' }],
  ['Grep', { field: 'path', access: 'read' }],
  ['Glob', { field: 'path', access: 'read' }],
]);

function judgeReviewer(call: ToolCall, path: string): Decision {
  // A link could point the packet to files that the owner did not release.
  const packet = withoutLinks(call.project, ...PACKET);
  if (packet === undefined || !existsSync(packet)) {
    return refuse('there is no review packet, or it is behind a link');
  }
  const [, real] = resolveForms(path, call.cwd);
  return isInside(real, packet)
    ? PASS
    : refuse('reviewers may read only the review packet');
}

/** The folder in which a search with this pattern starts. */
function searchStart(path: string, pattern: string): string {
  const folder = /^[^*?[{]*[\\/]/.exec(pattern)?.[0] ?? '';
  return isAbsolute(folder) || folder.startsWith('~')
    ? folder
    : join(path, folder);
}

export function judgeFileTool(call: ToolCall): Decision {
  const tool = TOOLS.get(call.tool);
  if (!tool) return refuse(`the tool ${call.tool} is unknown to this guard`);
  if (isResearcher(call.agent)) {
    return refuse('the research agent may not use files');
  }
  const isSearch = call.tool === 'Grep' || call.tool === 'Glob';
  const path =
    isSearch && call.input[tool.field] === undefined
      ? call.cwd
      : requireText(call.input, tool.field);
  const reviews = isReviewer(call.agent);
  const paths = [path];
  const decisions: Decision[] = [];

  const patternField = { Grep: 'glob', Glob: 'pattern' }[call.tool];
  const pattern = patternField && call.input[patternField];
  if (patternField && pattern !== undefined) {
    const text = requireText(call.input, patternField);
    paths.push(searchStart(path, text));
    if (patternMatchesSecret(text)) {
      decisions.push(refuse('this pattern is aimed at secrets'));
    }
    if (/^(?:[\\/~]|[a-z]:)|(?:^|[\\/{,])\.\.(?:[\\/]|$)/i.test(text)) {
      decisions.push(
        reviews
          ? refuse('reviewers may search only the review packet')
          : ask('this pattern can leave the search folder'),
      );
    }
  }
  for (const each of paths) {
    decisions.push(judgePath(each, tool.access, call));
    if (reviews) decisions.push(judgeReviewer(call, each));
  }
  if (reviews && tool.access === 'write') {
    decisions.push(refuse('reviewers may not change files'));
  }
  return strictest(decisions);
}
