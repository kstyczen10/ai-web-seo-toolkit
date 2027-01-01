import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it as base } from 'vitest';
import type { CheckOutcome } from '../../tools/review-packet/check.ts';
import { checkReview } from '../../tools/review-packet/check.ts';
import { runGuard } from '../helpers/guards.ts';
import {
  REVIEWER_NAMES,
  TestRepository,
} from '../helpers/review-repository.ts';

// One packet is built once and copied for each test, which is much faster.
let source: TestRepository;
beforeAll(async () => {
  source = new TestRepository();
  source.write('src/a.ts', 'export const a = 2;\n');
  await source.build();
}, 60_000);
afterAll(() => source.remove());

const it = base.extend<{ repo: TestRepository }>({
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use) => {
    const repo = new TestRepository(source);
    await use(repo);
    repo.remove();
  },
});
const reviewAll = (repo: TestRepository, suffix = '1') => {
  for (const name of REVIEWER_NAMES) repo.review(name, `${name}-${suffix}`);
};
const check = (repo: TestRepository): CheckOutcome => checkReview(repo.project);
const reasons = (repo: TestRepository) => {
  const { code, problems } = check(repo);
  return [code, problems.join('\n')] as const;
};
const remove = (repo: TestRepository, name: string) =>
  rmSync(join(repo.project, 'build/review', name), { recursive: true });
/** The order of attempts is decided by the time in milliseconds. */
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('attempts', { timeout: 60_000 }, () => {
  const [first = '', second = '', third = ''] = REVIEWER_NAMES;

  it('needs every reviewer', ({ repo }) => {
    repo.review(first, 'a1');
    repo.review(second, 'a2');
    expect(reasons(repo)).toEqual([
      2,
      `${third} has no review of the current packet`,
    ]);
  });

  it('an interrupted attempt is no review, also after a valid one', async ({
    repo,
  }) => {
    reviewAll(repo);
    await later();
    repo.start(first, 'again');
    expect(reasons(repo)).toEqual([2, expect.stringContaining('not finish')]);
    await later();
    repo.review(first, 'third');
    expect(check(repo)).toMatchObject({ code: 0 });
    expect(check(repo).notes.join()).toContain('again');
  });

  it('a missing final message is no review', ({ repo }) => {
    reviewAll(repo);
    repo.start(first, 'zz');
    repo.end(first, 'zz', undefined);
    expect(check(repo).code).toBe(2);
  });

  it('a second end or start makes the attempt invalid', ({ repo }) => {
    reviewAll(repo);
    const report = JSON.stringify(repo.report(first, `${first}-1`));
    expect(() => repo.end(first, `${first}-1`, report)).toThrow();
    expect(reasons(repo)).toEqual([2, expect.stringContaining('than once')]);
    expect(() => repo.start(second, `${second}-1`)).toThrow();
    expect(check(repo).problems).toHaveLength(2);
  });

  it('an end without a start is no attempt', ({ repo }) => {
    expect(() => repo.end(first, 'x', '{}')).toThrow('not registered');
    expect(existsSync(join(repo.project, 'build/review/reports'))).toBe(false);
  });

  it('a result of another reviewer or attempt does not count', ({ repo }) => {
    reviewAll(repo);
    repo.start(first, 'zy');
    repo.end(second, 'zy', JSON.stringify(repo.report(first, 'zy')));
    expect(reasons(repo)).toEqual([2, expect.stringContaining('another')]);
  });

  it('a copied report of another attempt does not count', async ({ repo }) => {
    reviewAll(repo);
    await later();
    repo.start(first, 'zx');
    repo.end(first, 'zx', JSON.stringify(repo.report(first, `${first}-1`)));
    expect(reasons(repo)).toEqual([
      2,
      expect.stringContaining('the attempt is another one'),
    ]);
  });

  it('a damaged record stops the check', ({ repo }) => {
    reviewAll(repo);
    const folder = `build/review/reports/${repo.packet().id}`;
    repo.write(`${folder}/${first}-1.start.json`, '{');
    expect(check(repo).code).toBe(2);
  });

  it('a review is stale if the packet was replaced', async ({ repo }) => {
    repo.review(first, 'a1');
    repo.review(second, 'a2');
    repo.start(third, 'a3');
    const report = JSON.stringify(repo.report(third, 'a3'));
    const { id } = repo.packet();
    // Even a new packet with the same content: something else could have been
    // in its place while the reviewer was reading.
    await repo.build();
    expect(repo.packet().id).toBe(id);
    repo.end(third, 'a3', report);
    // The two finished reviews belong to the earlier build as well.
    const { code, problems, notes } = check(repo);
    expect([code, problems.length]).toEqual([2, 3]);
    expect(notes).toEqual([expect.stringContaining('replaced')]);
  });

  it('a result for an older packet does not count', async ({ repo }) => {
    for (const name of REVIEWER_NAMES) repo.start(name, `${name}-old`);
    const old = REVIEWER_NAMES.map((name) =>
      JSON.stringify(repo.report(name, `${name}-old`)),
    );
    repo.write('src/a.ts', 'export const a = 3;\n');
    await repo.build();
    REVIEWER_NAMES.forEach((name, index) => {
      repo.end(name, `${name}-old`, old[index]);
    });
    const { code, problems } = check(repo);
    expect(code).toBe(2);
    expect(problems).toHaveLength(3);
    reviewAll(repo, 'new');
    expect(check(repo).code).toBe(0);
  });
});

describe('hook of Claude Code', { timeout: 60_000 }, () => {
  const CAPTURE = fileURLToPath(
    new URL('../../tools/review-packet/capture.ts', import.meta.url),
  );
  const send = (repo: TestRepository, event: object) =>
    runGuard(CAPTURE, JSON.stringify(event), repo.project);
  const event = (kind: string, reviewer: string, extra: object = {}) => ({
    ...{ hook_event_name: kind, agent_type: reviewer },
    ...{ agent_id: `agent-${reviewer}`, ...extra },
  });

  it('records reviewers that run at the same time', async ({ repo }) => {
    const starts = await Promise.all(
      REVIEWER_NAMES.map((name) => send(repo, event('SubagentStart', name))),
    );
    starts.forEach(({ code, stdout }, index) => {
      expect(code).toBe(0);
      expect(stdout).toContain(repo.packet().id);
      expect(stdout).toContain(`agent-${REVIEWER_NAMES[index]}`);
    });
    const ends = await Promise.all(
      REVIEWER_NAMES.map((name) => {
        const report = repo.report(name, `agent-${name}`);
        const last_assistant_message = JSON.stringify(report);
        return send(
          repo,
          event('SubagentStop', name, { last_assistant_message }),
        );
      }),
    );
    expect(ends.map(({ code }) => code)).toEqual([0, 0, 0]);
    expect(check(repo)).toMatchObject({ code: 0, notes: [] });
  });

  it('keeps the original text of the reviewer', async ({ repo }) => {
    const [name = ''] = REVIEWER_NAMES;
    const text = 'Not JSON: ż "quoted"\n```\n';
    await send(repo, event('SubagentStart', name));
    await send(
      repo,
      event('SubagentStop', name, { last_assistant_message: text }),
    );
    const path = join(
      ...[repo.project, 'build/review/reports', repo.packet().id],
      `agent-${name}.end.json`,
    );
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      message: text,
    });
    expect(check(repo).code).toBe(2);
  });

  it('ignores other agents', async ({ repo }) => {
    for (const name of ['Explore', 'plugin:code-reviewer', '']) {
      const result = await send(repo, event('SubagentStart', name));
      expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
    }
    expect(readdirSync(join(repo.project, 'build/review')).sort()).toEqual([
      'build-id',
      'packet',
    ]);
  });

  it('tells a reviewer without a valid packet to stop', async ({ repo }) => {
    remove(repo, 'build-id');
    const [name = ''] = REVIEWER_NAMES;
    const { stdout, stderr } = await send(repo, event('SubagentStart', name));
    expect(stdout).toContain('Do not review');
    expect(stderr).toContain('not recorded');
  });

  it('reports invalid events', async ({ repo }) => {
    const [name = ''] = REVIEWER_NAMES;
    const bad = event('SubagentStop', name, { agent_id: '../x' });
    expect((await send(repo, bad)).code).toBe(1);
    expect((await runGuard(CAPTURE, '{', repo.project)).code).toBe(1);
  });
});
