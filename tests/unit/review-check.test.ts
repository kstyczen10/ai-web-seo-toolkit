import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it as base } from 'vitest';
import type { CheckOutcome } from '../../tools/review-packet/check.ts';
import { checkReview } from '../../tools/review-packet/check.ts';
import type { Report } from '../../tools/review-packet/report.ts';
import {
  CRITERIA,
  finding,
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
const today = new Date().toISOString().slice(0, 10);
const OWNER = { words: 'I accept this.', date: today };
const decision = (name: string, changes: object = {}) => ({
  ...{ finding: name, decision: 'declined', reason: 'Not needed.' },
  ...{ destination: null, owner: null },
  ...changes,
});

describe('complete review', { timeout: 60_000 }, () => {
  it('passes with three valid reports', ({ repo }) => {
    reviewAll(repo);
    expect(check(repo)).toMatchObject({ code: 0, problems: [] });
  });

  it('still passes after a commit of the same content', ({ repo }) => {
    reviewAll(repo);
    repo.commit('reviewed');
    expect(check(repo).code).toBe(0);
  });

  it.for<[string, (repo: TestRepository) => void]>([
    ['a changed file', (repo) => repo.write('src/a.ts', 'x\n')],
    ['a new file', (repo) => repo.write('src/new.ts', 'x\n')],
    ['a new baseline', (repo) => moveBaseline(repo)],
    ['a changed packet', (repo) => tamper(repo, 'packet/changes.diff')],
    ['a changed description', (repo) => tamper(repo, 'packet/PACKET.md')],
    ['a missing packet', (repo) => remove(repo, 'packet')],
    ['a missing build', (repo) => remove(repo, 'build-id')],
    ['damaged decisions', (repo) => repo.write(DECISIONS, '{')],
    ['unknown fields', (repo) => repo.write(DECISIONS, '{"version":1,"x":1}')],
  ])('has no result with %s', ([, change], { repo }) => {
    reviewAll(repo);
    change(repo);
    expect(check(repo).code).toBe(2);
  });
});

const DECISIONS = 'build/review/decisions.json';
const remove = (repo: TestRepository, name: string) =>
  rmSync(join(repo.project, 'build/review', name), { recursive: true });
const tamper = (repo: TestRepository, name: string) => {
  const path = `build/review/${name}`;
  repo.write(path, `${repo.read(path)}x`);
};
const moveBaseline = (repo: TestRepository) => {
  repo.commit('next');
  repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

/** The order of attempts is decided by the time in milliseconds. */
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('findings and decisions', { timeout: 60_000 }, () => {
  const blocking = {
    findings: [finding({ severity: 'high' })],
    verdict: 'blocking-findings',
  } as Partial<Report>;
  const small = { findings: [finding()] } as Partial<Report>;
  const review = (repo: TestRepository, changes: Partial<Report>) => {
    reviewAll(repo);
    repo.review('code-reviewer', 'zz', changes);
  };

  it('each finding needs a decision with its details', ({ repo }) => {
    review(repo, small);
    expect(reasons(repo)).toEqual([1, expect.stringContaining('a decision')]);
    repo.decide([decision('zz/C-1', { decision: 'deferred' })]);
    expect(reasons(repo)).toEqual([1, expect.stringContaining('destination')]);
    repo.decide([
      decision('zz/C-1', { decision: 'deferred', destination: 'M4' }),
    ]);
    expect(check(repo).code).toBe(0);
    repo.decide([decision('zz/C-1')]);
    expect(check(repo).code).toBe(0);
  });

  it.for(['declined', 'deferred'])(
    "a high finding is %s only with the owner's words",
    (kind, { repo }) => {
      review(repo, blocking);
      const entry = { decision: kind, destination: 'M4' };
      repo.decide([decision('zz/C-1', entry)]);
      expect(reasons(repo)).toEqual([1, expect.stringContaining('own words')]);
      repo.decide([decision('zz/C-1', { ...entry, owner: OWNER })]);
      expect(check(repo).code).toBe(0);
      for (const owner of [
        { words: ' ', date: today },
        { words: 'Yes', date: '2999-01-01' },
        { words: 'Yes', date: 'today' },
      ]) {
        repo.decide([decision('zz/C-1', { ...entry, owner })]);
        expect(check(repo).code).toBe(2);
      }
    },
  );

  it('"fixed" needs a new packet, and old findings stay', async ({ repo }) => {
    review(repo, blocking);
    repo.decide([decision('zz/C-1', { decision: 'fixed' })]);
    expect(reasons(repo)).toEqual([1, expect.stringContaining('unchanged')]);
    repo.write('src/a.ts', 'export const a = 3;\n');
    await repo.build();
    reviewAll(repo, 'new');
    expect(check(repo).code).toBe(0);
    repo.decide([]);
    expect(reasons(repo)).toEqual([1, expect.stringContaining('zz/C-1')]);
  });

  it('repeating a review does not remove its findings', async ({ repo }) => {
    review(repo, blocking);
    await later();
    repo.review('code-reviewer', 'repeated');
    expect(reasons(repo)).toEqual([1, expect.stringContaining('zz/C-1')]);
  });

  it('refuses unknown and repeated decisions', ({ repo }) => {
    reviewAll(repo);
    repo.decide([decision('zz/C-9')]);
    expect(reasons(repo)).toEqual([1, expect.stringContaining('unknown')]);
    repo.decide([decision('zz/C-9'), decision('zz/C-9')]);
    expect(check(repo).code).toBe(2);
  });

  it('an unread file makes the review incomplete', ({ repo }) => {
    reviewAll(repo);
    repo.review('qa-reviewer', 'zz', {
      reviewed: [],
      notReviewed: [{ path: 'src/a.ts', reason: 'No time.' }],
      verdict: 'incomplete',
    });
    expect(reasons(repo)).toEqual([1, expect.stringContaining('every file')]);
  });
});

describe('packets that cannot pass', { timeout: 60_000 }, () => {
  it('incomplete coverage', async ({ repo }) => {
    repo.write('a.png', new Uint8Array([0xff, 0]));
    await repo.build();
    for (const name of REVIEWER_NAMES) {
      repo.review(name, name, {
        reviewed: ['src/a.ts'],
        notReviewed: [{ path: 'a.png', reason: 'Not in the packet.' }],
        verdict: 'incomplete',
      });
    }
    const [code, text] = reasons(repo);
    expect(code).toBe(1);
    expect(text).toContain('the coverage is incomplete');
  });

  it('failed or missing automatic checks', async ({ repo }) => {
    await repo.build({ runChecks: () => [{ name: 'lint', passed: false }] });
    reviewAll(repo);
    expect(reasons(repo)).toEqual([1, 'the check lint failed']);
    await repo.build({ runChecks: () => [] });
    reviewAll(repo, '2');
    expect(reasons(repo)).toEqual([1, 'no automatic check was run']);
  });

  it('changed criteria without the words of the owner', async ({ repo }) => {
    repo.write(CRITERIA, '# Spec\n\n- AC-1: At least 10 characters.\n');
    await repo.build();
    reviewAll(repo);
    expect(reasons(repo)).toEqual([1, expect.stringContaining('criteria')]);
    const { id: packetId } = repo.packet();
    repo.decide([], { packetId: '0'.repeat(64), ...OWNER });
    expect(check(repo).code).toBe(1);
    repo.decide([], { packetId, ...OWNER });
    expect(check(repo).code).toBe(0);
  });
});
