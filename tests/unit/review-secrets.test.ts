import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it as base } from 'vitest';
import type { TestRepository } from '../helpers/review-repository.ts';
import {
  CRITERIA,
  freshRepository,
  TOKEN,
} from '../helpers/review-repository.ts';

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

const hasPacket = (repo: TestRepository) =>
  existsSync(join(repo.project, 'build/review/packet'));

describe(
  'secrets stop the packet, and their value is not shown',
  options,
  () => {
    const places: [string, (repo: TestRepository) => void][] = [
      ['a file', (repo) => repo.write('notes.txt', `x\n${TOKEN}\n`)],
      ['the name of a file', (repo) => repo.write(`docs/${TOKEN}.md`, 'x\n')],
      [
        'proposed criteria',
        (repo) => repo.write(CRITERIA, `# Spec\n${TOKEN}\n`),
      ],
      [
        'a deleted line',
        (repo) => {
          repo.write('src/a.ts', `// ${TOKEN}\n`);
          repo.commit('mistake');
          repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
          repo.write('src/a.ts', 'export const a = 2;\n');
        },
      ],
      [
        'an unchanged project rule',
        (repo) => {
          repo.write('docs/requirements.md', `${TOKEN}\n`);
          repo.commit('mistake');
          repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
          repo.write('src/a.ts', 'export const a = 4;\n');
        },
      ],
      [
        'the name of an excluded file',
        (repo) => repo.write(`${TOKEN}.png`, new Uint8Array([0xff, 0])),
      ],
    ];
    it.for(places)('in %s', async ([, place], { repo }) => {
      place(repo);
      const result = await repo.build();
      expect(result.built).toBe(false);
      expect(JSON.stringify(result)).toContain('possible secret (github-pat)');
      expect(JSON.stringify(result)).not.toContain(TOKEN);
      expect(hasPacket(repo)).toBe(false);
    });

    it('names the original file and line', async ({ repo }) => {
      repo.write('notes.txt', `x\n${TOKEN}\n`);
      expect(await repo.build()).toMatchObject({
        problems: expect.arrayContaining([
          expect.stringMatching(/^files\/\d+\.txt \("notes\.txt"\), line 2: /),
        ]),
      });
    });

    it('leaves no copies behind', async ({ repo }) => {
      const copies = () =>
        readdirSync(tmpdir()).filter((name) => /^review-scan-/.test(name));
      const before = new Set(copies());
      repo.write('notes.txt', TOKEN);
      await repo.build();
      // Other test files run at the same time, so only finished ones count.
      const own = copies().filter((name) => !before.has(name));
      await expect
        .poll(() => own.filter((name) => existsSync(join(tmpdir(), name))), {
          timeout: 20_000,
        })
        .toEqual([]);
    });
  },
);
