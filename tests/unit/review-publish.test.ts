/**
 * Putting a finished packet in place. On Windows, another program, such as a
 * virus scanner, can open the new files for a moment. Then moving the folder
 * fails, although nothing is wrong.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it as base,
  vi,
} from 'vitest';
import { checkReview } from '../../tools/review-packet/check.ts';
import { cleanEnvironment } from '../../tools/secret-scan/scan.ts';
import {
  CRITERIA,
  FAKE_GITLEAKS,
  REVIEWER_NAMES,
  TestRepository,
} from '../helpers/review-repository.ts';

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  return {
    ...original,
    renameSync: vi.fn(original.renameSync),
    rmSync: vi.fn(original.rmSync),
  };
});
const real = await vi.importActual<typeof fs>('node:fs');
const rename = vi.mocked(fs.renameSync);
const remove = vi.mocked(fs.rmSync);
const options = { timeout: 60_000 };

const NEWER = '11111111-2222-4333-8444-555555555555';

/** Runs `fault` instead of the first removal of the previous packet. */
function onFirstRemoval(fault: () => never) {
  let isFirst = true;
  remove.mockImplementation((path, settings) => {
    if (isFirst && /[\\/]packet$/.test(String(path))) {
      isFirst = false;
      fault();
    }
    real.rmSync(path, settings);
  });
}

/** An error like those of the operating system. */
const systemError = (code: string) =>
  Object.assign(new Error(`${code}: not permitted`), { code });

// A packet with three valid reviews, built once and copied for each test.
let source: TestRepository;
beforeAll(async () => {
  source = new TestRepository();
  source.write('src/a.ts', 'export const a = 2;\n');
  await source.build();
  reviewAll(source, 'first');
}, 60_000);
afterAll(() => source.remove());
beforeEach(() => {
  rename.mockReset().mockImplementation(real.renameSync);
  remove.mockReset().mockImplementation(real.rmSync);
});

const it = base.extend<{ repo: TestRepository }>({
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use) => {
    const repo = new TestRepository(source);
    await use(repo);
    rename.mockImplementation(real.renameSync);
    remove.mockImplementation(real.rmSync);
    repo.remove();
  },
});

function reviewAll(repo: TestRepository, suffix: string) {
  for (const name of REVIEWER_NAMES) repo.review(name, `${name}-${suffix}`);
}
const check = (repo: TestRepository) => checkReview(repo.project);
const inReview = (repo: TestRepository, name = '') =>
  join(repo.project, 'build/review', name);
const buildId = (repo: TestRepository) =>
  real.readFileSync(inReview(repo, 'build-id'), 'utf8');
const unfinished = (repo: TestRepository) =>
  real.readdirSync(inReview(repo)).filter((name) => name.startsWith('new-'));
/** Every saved report with its content. */
const history = (repo: TestRepository) =>
  real
    .readdirSync(inReview(repo, 'reports'), {
      recursive: true,
      withFileTypes: true,
    })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, real.readFileSync(path, 'utf8')];
    })
    .sort();

describe('a temporary failure', options, () => {
  it.for(['EPERM', 'EACCES', 'EBUSY'])(
    '%s while moving is repeated',
    async (code, { repo }) => {
      const before = history(repo);
      const fail = () => {
        throw systemError(code);
      };
      rename.mockImplementationOnce(fail).mockImplementationOnce(fail);
      const { built } = await repo.build();
      expect(built).toBe(true);
      expect(rename).toHaveBeenCalledTimes(3);
      expect(unfinished(repo)).toEqual([]);
      expect(history(repo)).toEqual(before);
      // It is a new build: earlier reviews do not count, new ones do.
      expect(check(repo).code).toBe(2);
      reviewAll(repo, 'again');
      expect(check(repo).code).toBe(0);
    },
  );

  it('while removing the previous packet is repeated', async ({ repo }) => {
    onFirstRemoval(() => {
      throw systemError('EPERM');
    });
    expect((await repo.build()).built).toBe(true);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(unfinished(repo)).toEqual([]);
  });
});

it(
  'the shared folder is removed without hidden retries',
  options,
  async ({ repo }) => {
    // Retries inside rmSync would not check the build identity and links again.
    onFirstRemoval(() => {
      throw systemError('EBUSY');
    });
    expect((await repo.build()).built).toBe(true);
    const retriesFor = (pattern: RegExp) =>
      remove.mock.calls
        .filter(([path]) => pattern.test(String(path)))
        .map(([, settings]) => settings?.maxRetries ?? 0);
    expect(retriesFor(/[\\/]review[\\/]packet$/)).toEqual([0, 0]);
    // Only this build uses its temporary folder.
    expect(retriesFor(/[\\/]review[\\/]new-[^\\/]+$/)).toEqual([3]);
  },
);

describe('a lasting failure', options, () => {
  const fail = (code: string) =>
    rename.mockImplementation(() => {
      throw systemError(code);
    });

  it.for(['EPERM', 'EACCES', 'EBUSY'])(
    '%s stops after a few attempts and leaves no valid review',
    async (code, { repo }) => {
      const before = history(repo);
      fail(code);
      const started = Date.now();
      await expect(repo.build()).rejects.toThrow(
        new RegExp(`another program.*${code}.*build the packet again`),
      );
      expect(rename).toHaveBeenCalledTimes(6);
      expect(Date.now() - started).toBeLessThan(30_000);
      expect(check(repo).code).toBe(2);
      expect(() => repo.packet()).toThrow('did not finish');
      expect(() => repo.start('code-reviewer', 'x')).toThrow();
      expect(unfinished(repo)).toEqual([]);
      expect(history(repo)).toEqual(before);
    },
  );

  it('keeps its message if the new files cannot be removed', async ({
    repo,
  }) => {
    fail('EPERM');
    remove.mockImplementation((path, settings) => {
      if (String(path).includes('new-')) throw systemError('EPERM');
      real.rmSync(path, settings);
    });
    await expect(repo.build()).rejects.toThrow('another program');
    // The rest is never taken for a packet.
    expect(unfinished(repo)).toHaveLength(1);
    expect(check(repo).code).toBe(2);
  });

  it('can be settled by a later build', async ({ repo }) => {
    fail('EBUSY');
    await expect(repo.build()).rejects.toThrow('another program');
    rename.mockImplementation(real.renameSync);
    expect((await repo.build()).built).toBe(true);
    reviewAll(repo, 'again');
    expect(check(repo).code).toBe(0);
  });

  it('ends the command with code 2 and says what to do', ({ repo }) => {
    // The command runs in its own process, so the fault is loaded into it.
    const fault = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      fs.renameSync = () => {
        throw Object.assign(new Error('private detail'), { code: 'EPERM' });
      };
      syncBuiltinESMExports();`;
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        ...['--import', `data:text/javascript,${encodeURIComponent(fault)}`],
        fileURLToPath(
          new URL('../../tools/review-packet/cli.ts', import.meta.url),
        ),
        ...['build', '--criteria', CRITERIA, '--gitleaks', ...FAKE_GITLEAKS],
      ],
      { cwd: repo.project, env: cleanEnvironment(), encoding: 'utf8' },
    );
    expect([status, stdout]).toEqual([2, '']);
    expect(stderr).toMatch(
      /^No reliable result: .*another program.*EPERM.*build the packet again/,
    );
    expect(stderr).not.toContain('private detail');
  });
});

it('another error is not repeated', options, async ({ repo }) => {
  rename.mockImplementation(() => {
    throw systemError('ENOSPC');
  });
  await expect(repo.build()).rejects.toThrow('ENOSPC');
  expect(rename).toHaveBeenCalledTimes(1);
  expect(unfinished(repo)).toEqual([]);
  expect(check(repo).code).toBe(2);
});

describe('between two attempts', options, () => {
  it('a newer build that is finished stays untouched and valid', async ({
    repo,
  }) => {
    rename.mockImplementationOnce(() => {
      // The newer build finishes completely before the next attempt.
      real.writeFileSync(inReview(repo, 'build-id'), NEWER);
      real.cpSync(
        join(source.project, 'build/review/packet'),
        inReview(repo, 'packet'),
        { recursive: true },
      );
      throw systemError('EPERM');
    });
    await expect(repo.build()).rejects.toThrow('another build');
    expect(rename).toHaveBeenCalledTimes(1);
    expect(buildId(repo)).toBe(NEWER);
    expect(repo.packet().id).toBe(source.packet().id);
    expect(unfinished(repo)).toEqual([]);
    reviewAll(repo, 'newer');
    expect(check(repo).code).toBe(0);
  });

  it('a newer build that has only started is respected', async ({ repo }) => {
    const mark = `building ${NEWER}`;
    rename.mockImplementationOnce(() => {
      real.writeFileSync(inReview(repo, 'build-id'), mark);
      throw systemError('EBUSY');
    });
    await expect(repo.build()).rejects.toThrow('another build');
    expect(rename).toHaveBeenCalledTimes(1);
    expect(buildId(repo)).toBe(mark);
  });

  it('a newer build is not removed while the old packet is in use', async ({
    repo,
  }) => {
    onFirstRemoval(() => {
      real.writeFileSync(inReview(repo, 'build-id'), NEWER);
      throw systemError('EPERM');
    });
    await expect(repo.build()).rejects.toThrow('another build');
    expect(rename).not.toHaveBeenCalled();
    expect(buildId(repo)).toBe(NEWER);
    expect(repo.packet().id).toBe(source.packet().id);
  });

  it('two real builds: the newer one wins', async ({ repo }) => {
    let second: ReturnType<TestRepository['build']> | undefined;
    rename.mockImplementationOnce(() => {
      second = repo.build();
      throw systemError('EPERM');
    });
    await expect(repo.build()).rejects.toThrow('another build');
    expect((await second)?.built).toBe(true);
    reviewAll(repo, 'second');
    expect(check(repo).code).toBe(0);
    expect(unfinished(repo)).toEqual([]);
  });

  it('a link in the place of the packet is refused', async ({ repo }) => {
    const outside = join(repo.root, 'outside');
    real.mkdirSync(outside);
    real.writeFileSync(join(outside, 'private.txt'), 'x');
    rename.mockImplementationOnce(() => {
      real.symlinkSync(outside, inReview(repo, 'packet'), 'junction');
      throw systemError('EPERM');
    });
    await expect(repo.build()).rejects.toThrow('link');
    expect(rename).toHaveBeenCalledTimes(1);
    expect(real.readdirSync(outside)).toEqual(['private.txt']);
    expect(check(repo).code).toBe(2);
  });
});
