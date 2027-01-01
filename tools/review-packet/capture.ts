/**
 * Claude Code hook for SubagentStart and SubagentStop of the reviewers.
 *
 * Claude Code continues if this hook fails. So a failure is recorded as an
 * incident, and the check then has no reliable result. Only a hook that does not
 * run at all leaves no trace (docs/agent-security.md).
 */
import { readFileSync, writeSync } from 'node:fs';
import { readHookEvent, recordEnd, recordStart } from './attempts.ts';
import { ReviewError } from './snapshot.ts';

const project = process.env.CLAUDE_PROJECT_DIR;
let isStart = false;

const tellReviewer = (additionalContext: string) =>
  writeSync(
    1,
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext },
    }),
  );

try {
  if (!project) throw new ReviewError('the project folder is unknown');
  const event = readHookEvent(project, readFileSync(0, 'utf8'));
  isStart = event?.event === 'SubagentStart';
  if (event && isStart) tellReviewer(recordStart(project, event));
  else if (event) recordEnd(project, event);
} catch (error) {
  const reason =
    error instanceof ReviewError ? error.message : 'unexpected internal error';
  if (isStart) {
    tellReviewer(
      'This review attempt could not be registered. Do not review. Answer only: "No valid review packet."',
    );
  }
  writeSync(2, `The review attempt was not recorded: ${reason}\n`);
  process.exitCode = isStart ? 0 : 1;
}
