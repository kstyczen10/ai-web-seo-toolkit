/**
 * Situations in which an earlier success must not stay valid. The first five
 * groups are the defects found by the independent review of 2026-12-31.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it as base } from 'vitest';
import { checkReview } from '../../tools/review-packet/check.ts';
import { runGuard } from '../helpers/guards.ts';
import {
  finding,
  REVIEWER_NAMES,
  TestRepository,
  TOKEN,
} from '../helpers/review-repository.ts';

const A = 'export const a = 2;\n';
const B = 'export const a = 3;\n';
const options = { timeout: 60_000 };

// A packet with three valid reviews, built once and copied for each test.
let source: TestRepository;
beforeAll(async () => {
  source = new TestRepository();
  source.write('src/a.ts', A);
  await source.build();
  reviewAll(source, 'first');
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

function reviewAll(repo: TestRepository, suffix: string) {
  for (const name of REVIEWER_NAMES) repo.review(name, `${name}-${suffix}`);
}
const check = (repo: TestRepository) => checkReview(repo.project);
const inReview = (repo: TestRepository, name: string) =>
  join(repo.project, 'build/review', name);
const later = () => new Promise((resolve) => setTimeout(resolve, 5));
const incomplete = {
  ...{ reviewed: [], verdict: 'incomplete' as const },
  notReviewed: [{ path: 'src/a.ts', reason: 'No time.' }],
};

it('starts from a review that passes', options, ({ repo }) => {
  expect(check(repo)).toMatchObject({ code: 0, problems: [], notes: [] });
});

describe('1: reports for another packet', options, () => {
  it('never complete a review of the restored content', async ({ repo }) => {
    await later();
    repo.review('qa-reviewer', 'qa-incomplete', incomplete);
    expect(check(repo).code).toBe(1);

    repo.write('src/a.ts', B);
    await repo.build();
    reviewAll(repo, 'b');
    expect(check(repo).code).toBe(0);

    repo.write('src/a.ts', A);
    await repo.build();
    expect(check(repo).code).toBe(2);
    expect(check(repo).problems).toHaveLength(3);
    reviewAll(repo, 'again');
    expect(check(repo).code).toBe(0);
  });

  it('do not replace a later or incomplete current report', async ({
    repo,
  }) => {
    await later();
    repo.review('qa-reviewer', 'qa-incomplete', incomplete);
    // A complete report for another packet that started later.
    const other = 'f'.repeat(64);
    const { id, manifest } = repo.packet();
    const folder = `build/review/reports/${other}`;
    const report = repo.report('qa-reviewer', 'other', { packetId: other });
    repo.write(
      `${folder}/other.start.json`,
      JSON.stringify({
        ...{ packetId: other, base: manifest.base, reviewer: 'qa-reviewer' },
        ...{ buildId: 'x', attempt: 'other', started: Date.now() + 1000 },
      }),
    );
    repo.write(
      `${folder}/other.end.json`,
      JSON.stringify({
        ...{ buildId: 'x', reviewer: 'qa-reviewer' },
        message: JSON.stringify(report),
      }),
    );
    expect(repo.packet().id).toBe(id);
    const { code, problems } = check(repo);
    expect(code).toBe(1);
    expect(problems).toEqual(['qa-reviewer did not review every file']);
  });

  it('of an earlier build with the same content do not count', async ({
    repo,
  }) => {
    const { id } = repo.packet();
    await repo.build();
    expect(repo.packet().id).toBe(id);
    expect(check(repo).code).toBe(2);
  });

  it('keep their findings open', async ({ repo }) => {
    repo.write('src/a.ts', B);
    await repo.build();
    repo.review('code-reviewer', 'found', { findings: [finding()] });
    repo.write('src/a.ts', A);
    await repo.build();
    reviewAll(repo, 'again');
    const { code, problems } = check(repo);
    expect(code).toBe(1);
    expect(problems.join()).toContain('found/C-1');
  });

  it('a finding of the same content cannot be "fixed" by a rebuild', async ({
    repo,
  }) => {
    await later();
    repo.review('code-reviewer', 'found', { findings: [finding()] });
    await repo.build();
    reviewAll(repo, 'again');
    repo.decide([
      {
        ...{ finding: 'found/C-1', decision: 'fixed', reason: 'Done.' },
        ...{ destination: null, owner: null },
      },
    ]);
    expect(check(repo).code).toBe(1);
    expect(check(repo).problems.join()).toContain('unchanged');
  });

  it('a commit without a rebuild keeps the review', ({ repo }) => {
    repo.commit('reviewed');
    expect(check(repo).code).toBe(0);
  });
});

describe('2: unexpected completion or failed capture', options, () => {
  const CAPTURE = fileURLToPath(
    new URL('../../tools/review-packet/capture.ts', import.meta.url),
  );
  const send = (repo: TestRepository, text: string) =>
    runGuard(CAPTURE, text, repo.project);
  const [first = '', second = ''] = REVIEWER_NAMES;

  it('an unregistered result ends the success of its reviewer', async ({
    repo,
  }) => {
    await later();
    const report = repo.report(first, 'unknown', { findings: [finding()] });
    expect(() => repo.end(first, 'unknown', JSON.stringify(report))).toThrow(
      'not registered',
    );
    const { code, problems } = check(repo);
    expect(code).toBe(2);
    expect(problems).toEqual([expect.stringContaining(first)]);
    expect(problems.join()).toContain('not registered');

    // A new review settles it, but its finding is not lost.
    await later();
    repo.review(first, 'repeated');
    const next = check(repo);
    expect(next.code).toBe(1);
    expect(next.problems).toEqual([expect.stringContaining('/C-1')]);
    expect(next.notes.join()).toContain('not registered');
  });

  it('a second completion of a replaced attempt counts too', async ({
    repo,
  }) => {
    await later();
    repo.review(first, 'newer');
    await later();
    expect(() => repo.end(first, `${first}-first`, '{}')).toThrow();
    expect(check(repo).code).toBe(2);
  });

  it('a new build starts without the earlier incident', async ({ repo }) => {
    expect(() => repo.end(first, 'unknown', '{}')).toThrow();
    await repo.build();
    await later();
    reviewAll(repo, 'again');
    expect(check(repo).code).toBe(0);
  });

  it('an agent continued after a rebuild is no new review', async ({
    repo,
  }) => {
    repo.write('src/a.ts', B);
    await repo.build();
    reviewAll(repo, 'again');
    expect(check(repo).code).toBe(0);
    await later();
    expect(() => repo.start(first, `${first}-first`)).toThrow('continued');
    expect(check(repo).code).toBe(2);
  });

  it('a failed registration ends the success', async ({ repo }) => {
    await later();
    const event = {
      ...{ hook_event_name: 'SubagentStart', agent_type: second },
      agent_id: `${second}-first`,
    };
    const { stdout } = await send(repo, JSON.stringify(event));
    expect(stdout).toContain('Do not review');
    expect(check(repo).code).toBe(2);
    expect(check(repo).problems).toHaveLength(1);
  });

  it.for<[string, object, number]>([
    [
      'an invalid identifier',
      { agent_type: 'qa-reviewer', agent_id: '../x' },
      1,
    ],
    ['no identifier', { agent_type: 'qa-reviewer' }, 1],
    [
      'an unknown event',
      { agent_type: 'qa-reviewer', agent_id: 'x', hook_event_name: 'Other' },
      1,
    ],
    ['no agent type', { agent_id: 'x' }, 3],
  ])(
    'an event with %s ends the success',
    async ([, fields, count], { repo }) => {
      await later();
      const event = { hook_event_name: 'SubagentStop', ...fields };
      expect((await send(repo, JSON.stringify(event))).code).toBe(1);
      const { code, problems } = check(repo);
      expect([code, problems.length]).toEqual([2, count]);
    },
  );

  it('an unreadable event ends the success of all reviewers', async ({
    repo,
  }) => {
    await later();
    expect((await send(repo, '{')).code).toBe(1);
    expect(check(repo)).toMatchObject({ code: 2 });
    expect(check(repo).problems).toHaveLength(3);
  });

  it('a damaged incident record gives no result', ({ repo }) => {
    repo.write('build/review/incidents/x.json', '{');
    expect(check(repo).code).toBe(2);
  });

  it('without a place for the record, the build becomes invalid', ({
    repo,
  }) => {
    const outside = join(repo.root, 'outside');
    mkdirSync(outside);
    const link = inReview(repo, 'incidents');
    symlinkSync(outside, link, 'junction');
    expect(() => repo.end(first, 'unknown', '{}')).toThrow();
    expect(readdirSync(outside)).toEqual([]);
    rmSync(link, { recursive: true });
    expect(check(repo).code).toBe(2);
  });
});

describe('3: a build that fails', options, () => {
  const saved = (repo: TestRepository) =>
    readdirSync(inReview(repo, 'reports'), { recursive: true });

  it.for<[string, (repo: TestRepository) => Promise<unknown>]>([
    ['missing criteria', (repo) => repo.build({ criteria: 'missing.md' })],
    ['missing Gitleaks', (repo) => repo.build({ gitleaks: ['/missing'] })],
    [
      'a crash of the checks',
      (repo) =>
        repo.build({
          runChecks: () => {
            throw new Error('crash');
          },
        }),
    ],
    [
      'a possible secret',
      async (repo) => {
        repo.write('notes.txt', TOKEN);
        const { built } = await repo.build();
        repo.write('src/a.ts', A);
        rmSync(join(repo.project, 'notes.txt'));
        if (!built) throw new Error('not built');
      },
    ],
  ])('invalidates the earlier review: %s', async ([, build], { repo }) => {
    const reports = saved(repo);
    await expect(build(repo)).rejects.toThrow();
    const { code, problems } = check(repo);
    expect(code).toBe(2);
    expect(problems.join()).toContain('build');
    expect(() => repo.start('code-reviewer', 'x')).toThrow();
    // The reports are still there, but only as history.
    expect(saved(repo)).toEqual(reports);
    await repo.build();
    expect(check(repo).code).toBe(2);
  });

  it('an attempt that was running is stale', async ({ repo }) => {
    await later();
    repo.start('qa-reviewer', 'running');
    const report = JSON.stringify(repo.report('qa-reviewer', 'running'));
    await expect(repo.build({ criteria: 'missing.md' })).rejects.toThrow();
    repo.end('qa-reviewer', 'running', report);
    expect(check(repo).code).toBe(2);
  });

  it('an older build cannot finish after a newer one started', async ({
    repo,
  }) => {
    const runChecks = async () => {
      await repo.build({ criteria: 'missing.md' }).catch(() => undefined);
      return [{ name: 'lint', passed: true }];
    };
    await expect(repo.build({ runChecks })).rejects.toThrow('another build');
    expect(check(repo).code).toBe(2);
  });
});

/** Moves a part of the evidence out of the project and links to it. */
function moveOut(repo: TestRepository, name: string): string {
  const outside = join(repo.root, 'outside');
  renameSync(inReview(repo, name), outside);
  symlinkSync(outside, inReview(repo, name), 'junction');
  return outside;
}
const content = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, readFileSync(path, 'utf8')];
    })
    .sort();

describe('4: a linked packet', options, () => {
  it.for(['packet', 'packet/files'])(
    'is refused: %s',
    async (name, { repo }) => {
      const outside = moveOut(repo, name);
      const before = content(outside);
      expect(check(repo).code).toBe(2);
      expect(() => repo.packet()).toThrow();
      expect(() => repo.start('code-reviewer', 'x')).toThrow();
      if (name === 'packet') {
        await expect(repo.build()).rejects.toThrow('link');
      }
      expect(content(outside)).toEqual(before);
    },
  );
});

describe('5: other linked evidence', options, () => {
  it('is refused for the reports, and nothing is written', ({ repo }) => {
    const outside = moveOut(repo, 'reports');
    const before = content(outside);
    expect(check(repo).code).toBe(2);
    expect(check(repo).problems.join()).toContain('link');
    expect(() => repo.start('code-reviewer', 'x')).toThrow('link');
    expect(() => repo.end('code-reviewer', 'x', '{}')).toThrow('link');
    expect(content(outside)).toEqual(before);
  });

  it('is refused for the reports of one packet', async ({ repo }) => {
    await later();
    repo.start('code-reviewer', 'open');
    const outside = moveOut(repo, `reports/${repo.packet().id}`);
    const before = content(outside);
    expect(check(repo).code).toBe(2);
    expect(() => repo.start('code-reviewer', 'x')).toThrow('link');
    expect(() => repo.end('code-reviewer', 'open', '{}')).toThrow('link');
    expect(content(outside)).toEqual(before);
  });

  it('is refused for the whole folder', ({ repo }) => {
    const outside = moveOut(repo, '.');
    const before = content(outside);
    expect(check(repo).code).toBe(2);
    expect(() => repo.start('code-reviewer', 'x')).toThrow('link');
    expect(content(outside)).toEqual(before);
  });

  it('is refused if a link has no target', ({ repo }) => {
    rmSync(inReview(repo, 'reports'), { recursive: true });
    symlinkSync(
      join(repo.root, 'nowhere'),
      inReview(repo, 'reports'),
      'junction',
    );
    expect(check(repo).code).toBe(2);
    expect(() => repo.start('code-reviewer', 'x')).toThrow();
    expect(existsSync(join(repo.root, 'nowhere'))).toBe(false);
  });

  // Windows allows links to files only with additional rights.
  it
    .runIf(process.platform !== 'win32')
    .for([
      ...['build-id', 'packet/manifest.json', 'packet/PACKET.md'],
      ...['start', 'end', 'decisions.json'],
    ])('is refused for the file %s', (name, { repo }) => {
    repo.decide([]);
    const path = /^(?:start|end)$/.test(name)
      ? `reports/${repo.packet().id}/qa-reviewer-first.${name}.json`
      : name;
    moveOut(repo, path);
    expect(check(repo).code).toBe(2);
  });
});
