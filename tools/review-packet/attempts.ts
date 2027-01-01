/**
 * Records when a reviewer starts and what it returns.
 *
 * Each attempt has its own files, named after the identifier that Claude Code
 * gives the subagent, and no file is ever overwritten. So reviewers can finish
 * at the same time, and a missing or stale result stays visible.
 *
 *   build/review/reports/<packet ID>/<attempt>.start.json
 *   build/review/reports/<packet ID>/<attempt>.end.json
 *
 * Everything unexpected, for example a result without a registered start, is an
 * incident. It counts as the latest attempt of its reviewer, or of every
 * reviewer if that is unknown, so an earlier success does not stay valid:
 *
 *   build/review/incidents/<random name>.json
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { REVIEWERS } from '../agent-guards/hook.ts';
import {
  evidencePath,
  invalidateBuild,
  readBuildId,
  readPacket,
} from './packet.ts';
import { ReviewError } from './snapshot.ts';

export interface Attempt {
  /** Null only for an incident without a readable packet. */
  packetId: string | null;
  base: string | null;
  /** The build that the attempt belongs to. */
  buildId: string | null;
  /** Null for an incident that can concern every reviewer. */
  reviewer: string | null;
  attempt: string;
  /** Milliseconds; decides which attempt is the latest. */
  started: number;
  /** Final message of the reviewer. Undefined if it never finished. */
  message?: string;
  /** Why the result cannot be used, whatever it says. */
  problem?: string;
}

interface Start {
  packetId: string;
  base: string;
  buildId: string;
  reviewer: string;
  attempt: string;
  started: number;
}
interface End {
  buildId: string;
  reviewer: string;
  message: string | null;
}
interface Incident {
  packetId: string | null;
  base: string | null;
  buildId: string | null;
  reviewer: string | null;
  started: number;
  message: string | null;
  problem: string;
}

const ATTEMPT = /^[\w-]{1,100}$/;
const write = (path: string, value: unknown) =>
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });

export interface HookEvent {
  event: 'SubagentStart' | 'SubagentStop';
  reviewer: string;
  attempt: string;
  message: string | undefined;
}

/** The event of a reviewer cannot be used. */
class EventError extends ReviewError {
  readonly reviewer: string | null;
  readonly reply: string | undefined;

  constructor(reason: string, reviewer: string | null = null, reply?: string) {
    super(reason);
    this.reviewer = reviewer;
    this.reply = reply;
  }
}

/** Undefined for agents that are not reviewers of this project. */
function parseHookEvent(text: string): HookEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new EventError('the event is not valid JSON');
  }
  const fields = (value ?? {}) as Record<string, unknown>;
  const { hook_event_name: event, agent_type: reviewer } = fields;
  const { agent_id: attempt, last_assistant_message: reply } = fields;
  if (typeof reviewer !== 'string') {
    throw new EventError('the event does not name the agent');
  }
  if (!REVIEWERS.has(reviewer)) return undefined;
  const message = typeof reply === 'string' ? reply : undefined;
  if (event !== 'SubagentStart' && event !== 'SubagentStop') {
    throw new EventError('the event is unknown', reviewer, message);
  }
  if (typeof attempt !== 'string' || !ATTEMPT.test(attempt)) {
    const reason = 'the event has no valid agent identifier';
    throw new EventError(reason, reviewer, message);
  }
  return { event, reviewer, attempt, message };
}

function orNull<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Never throws, so that the first error stays the reported one. */
function recordIncident(
  project: string,
  reviewer: string | null,
  message: string | undefined,
  error: unknown,
): void {
  try {
    const packet = orNull(() => readPacket(project));
    const incident: Incident = {
      packetId: packet?.id ?? null,
      base: packet?.manifest.base ?? null,
      buildId: orNull(() => readBuildId(project)),
      ...{ reviewer, started: Date.now(), message: message ?? null },
      problem:
        error instanceof ReviewError ? error.message : 'it was not recorded',
    };
    mkdirSync(evidencePath(project, 'incidents'), { recursive: true });
    write(evidencePath(project, 'incidents', `${randomUUID()}.json`), incident);
  } catch {
    // Without a record, the whole build must not stay valid.
    orNull(() => invalidateBuild(project));
  }
}

function findStart(project: string, attempt: string): string | undefined {
  const reports = evidencePath(project, 'reports');
  if (!existsSync(reports)) return undefined;
  return readdirSync(reports).find((name) =>
    existsSync(
      join(evidencePath(project, 'reports', name), `${attempt}.start.json`),
    ),
  );
}

function start(project: string, { reviewer, attempt }: HookEvent): string {
  const buildId = readBuildId(project);
  const { id: packetId, manifest } = readPacket(project);
  // Another build could have finished while the packet was read.
  if (readBuildId(project) !== buildId) {
    throw new ReviewError('the packet was replaced');
  }
  // A continued agent has seen its earlier answer, so this is no new review.
  if (findStart(project, attempt) !== undefined) {
    throw new ReviewError('it was continued or finished more than once');
  }
  mkdirSync(evidencePath(project, 'reports', packetId), { recursive: true });
  const record: Start = {
    ...{ packetId, base: manifest.base, buildId },
    ...{ reviewer, attempt, started: Date.now() },
  };
  const name = `${attempt}.start.json`;
  write(evidencePath(project, 'reports', packetId, name), record);
  return `Values for your report: "packetId": "${packetId}", "reviewer": "${reviewer}", "attempt": "${attempt}".`;
}

function end(project: string, event: HookEvent): void {
  const { reviewer, attempt, message = null } = event;
  const packetId = findStart(project, attempt);
  if (packetId === undefined) {
    throw new ReviewError('this attempt was not registered at its start');
  }
  const path = evidencePath(
    project,
    'reports',
    packetId,
    `${attempt}.end.json`,
  );
  if (existsSync(path)) {
    throw new ReviewError('it was continued or finished more than once');
  }
  // Without a current build, the empty value does not match the start.
  const buildId = orNull(() => readBuildId(project)) ?? '';
  const record: End = { buildId, reviewer, message };
  write(path, record);
}

function orIncident<T>(project: string, event: HookEvent, record: () => T): T {
  try {
    return record();
  } catch (error) {
    recordIncident(project, event.reviewer, event.message, error);
    throw error;
  }
}

/** Registers an attempt and returns the text that the reviewer receives. */
export const recordStart = (project: string, event: HookEvent): string =>
  orIncident(project, event, () => start(project, event));

export const recordEnd = (project: string, event: HookEvent): void =>
  orIncident(project, event, () => end(project, event));

/** Reads an event. One that cannot be read is recorded as an incident. */
export function readHookEvent(
  project: string,
  text: string,
): HookEvent | undefined {
  try {
    return parseHookEvent(text);
  } catch (error) {
    const { reviewer = null, reply } =
      error instanceof EventError ? error : { reply: undefined };
    recordIncident(project, reviewer, reply, error);
    throw error;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Names of the normal files in a folder. Anything else is damage. */
function listFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).map((entry) => {
    if (!entry.isFile()) {
      throw new ReviewError('review evidence contains a link or a folder');
    }
    return entry.name;
  });
}

function readIncidents(project: string): Attempt[] {
  const folder = evidencePath(project, 'incidents');
  if (!existsSync(folder)) return [];
  return listFiles(folder).map((name) => {
    const value = readJson(join(folder, name)) as Partial<Incident> | undefined;
    const { packetId, base, buildId, reviewer } = value ?? {};
    const { started, message, problem } = value ?? {};
    if (
      [packetId, base, buildId, reviewer].some(
        (field) => field !== null && typeof field !== 'string',
      ) ||
      typeof started !== 'number' ||
      typeof problem !== 'string'
    ) {
      throw new ReviewError('a saved incident is damaged');
    }
    return {
      ...{ packetId: packetId ?? null, base: base ?? null, started, problem },
      ...{ buildId: buildId ?? null, reviewer: reviewer ?? null },
      attempt: name.replace(/\.json$/, ''),
      ...(typeof message === 'string' ? { message } : {}),
    };
  });
}

/**
 * Reads every attempt and incident, the oldest first. Damaged files are never
 * skipped.
 */
export function readAttempts(project: string): Attempt[] {
  const attempts = readIncidents(project);
  const reports = evidencePath(project, 'reports');
  for (const packetId of existsSync(reports) ? readdirSync(reports) : []) {
    const folder = evidencePath(project, 'reports', packetId);
    const names = listFiles(folder);
    const ids = new Set(names.map((name) => name.replace(/\..*$/, '')));
    for (const attempt of ids) {
      const start = readJson(join(folder, `${attempt}.start.json`)) as
        Partial<Start> | undefined;
      if (
        start?.packetId !== packetId ||
        start.attempt !== attempt ||
        typeof start.base !== 'string' ||
        typeof start.buildId !== 'string' ||
        typeof start.started !== 'number' ||
        !REVIEWERS.has(start.reviewer ?? '')
      ) {
        throw new ReviewError('a saved review attempt is damaged');
      }
      const result: Attempt = {
        ...{ packetId, attempt, base: start.base, started: start.started },
        ...{ buildId: start.buildId, reviewer: start.reviewer ?? null },
      };
      const endName = `${attempt}.end.json`;
      const end = readJson(join(folder, endName)) as Partial<End> | undefined;
      if (typeof end?.message === 'string') result.message = end.message;
      if (!names.includes(endName)) result.problem = 'it did not finish';
      else if (typeof end?.message !== 'string') {
        result.problem = 'its result is missing or damaged';
      } else if (end.reviewer !== start.reviewer) {
        result.problem = 'it finished as another reviewer';
      } else if (end.buildId !== start.buildId) {
        result.problem = 'the packet was replaced during the review';
      }
      attempts.push(result);
    }
  }
  // At the same millisecond, the attempt with a problem counts as the latest.
  return attempts.sort(
    (a, b) =>
      a.started - b.started ||
      Number(a.problem !== undefined) - Number(b.problem !== undefined),
  );
}
