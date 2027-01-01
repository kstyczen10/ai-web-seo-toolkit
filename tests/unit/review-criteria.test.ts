import { describe, expect, it as base } from 'vitest';
import type { TestRepository } from '../helpers/review-repository.ts';
import { CRITERIA, freshRepository } from '../helpers/review-repository.ts';

const it = base.extend<{ repo: TestRepository }>({
  // eslint-disable-next-line no-empty-pattern
  repo: async ({}, use) => {
    const repo = freshRepository();
    repo.write('src/a.ts', 'export const a = 2;\n');
    await use(repo);
    repo.remove();
  },
});
// Each build starts many programs, which takes time on a busy computer.
const options = { timeout: 60_000 };

describe('acceptance criteria', options, () => {
  const load = async (repo: TestRepository, criteria = CRITERIA) => {
    await repo.build({ criteria });
    const { manifest, files } = repo.packet();
    const read = (name?: string) => name && files.get(name)?.toString();
    return {
      text: read('PACKET.md') ?? '',
      criteria: manifest.criteria.map((entry) => ({
        ...entry,
        previous: read(entry.previous),
        proposed: read(entry.proposed),
      })),
    };
  };
  const NOTICE = 'The proposed version is not approved.';

  it('unchanged: shows the approved version only', async ({ repo }) => {
    const { criteria, text } = await load(repo);
    expect(criteria).toMatchObject([{ path: CRITERIA, state: 'unchanged' }]);
    expect(criteria[0]?.previous).toContain('At least 50');
    expect(criteria[0]?.proposed).toBeUndefined();
    expect(text).not.toContain(NOTICE);
  });

  it('changed: shows both versions', async ({ repo }) => {
    repo.write(CRITERIA, '# Spec\n\n- AC-1: At least 10 characters.\n');
    const { criteria, text } = await load(repo);
    expect(criteria).toMatchObject([{ path: CRITERIA, state: 'changed' }]);
    expect(criteria[0]?.previous).toContain('At least 50');
    expect(criteria[0]?.proposed).toContain('At least 10');
    expect(text).toContain(NOTICE);
  });

  it('new: says that no previous version exists', async ({ repo }) => {
    repo.write('specs/002-b/spec.md', '# New\n');
    const { criteria, text } = await load(repo, 'specs/002-b/spec.md');
    expect(criteria).toMatchObject([{ state: 'new' }]);
    expect(text).toContain('| new | not available |');
    expect(text).toContain(NOTICE);
  });

  it('other changed, moved or deleted specifications are shown', async ({
    repo,
  }) => {
    repo.write('criteria.md', '# Easy\n');
    repo.git('rm', '--quiet', CRITERIA);
    const { criteria, text } = await load(repo, 'criteria.md');
    expect(criteria).toMatchObject([
      { path: 'criteria.md', state: 'new' },
      { path: CRITERIA, state: 'deleted' },
    ]);
    expect(criteria[1]?.previous).toContain('At least 50');
    expect(text).toContain(NOTICE);
  });

  it('a renamed file keeps its previous version', async ({ repo }) => {
    const rest = '- AC-2: This line stays as it is in both versions.\n';
    repo.write(CRITERIA, `- AC-1: At least 50 characters.\n${rest}`);
    repo.commit('longer');
    repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    repo.git('mv', CRITERIA, 'specs/001-a/moved.md');
    repo.write(
      'specs/001-a/moved.md',
      `- AC-1: At least 5 characters.\n${rest}`,
    );
    const { criteria } = await load(repo, 'specs/001-a/moved.md');
    expect(criteria[0]?.previous).toContain('At least 50');
  });
});
