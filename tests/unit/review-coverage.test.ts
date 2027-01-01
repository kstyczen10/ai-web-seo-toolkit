import { describe, expect, it as base } from 'vitest';
import {
  MAX_FILE_BYTES,
  MAX_PACKET_BYTES,
} from '../../tools/review-packet/packet.ts';
import type { TestRepository } from '../helpers/review-repository.ts';
import { freshRepository } from '../helpers/review-repository.ts';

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

describe('coverage', options, () => {
  const build = async (repo: TestRepository) => {
    await repo.build();
    return repo.packet().manifest;
  };

  it('is incomplete with a binary file', async ({ repo }) => {
    repo.write('a.png', new Uint8Array([0x89, 0x50, 0xff, 0]));
    const { coverage, gaps, changes } = await build(repo);
    expect(coverage).toBe('incomplete');
    expect(gaps).toEqual(['"a.png" (excluded: not text)']);
    expect(changes.find(({ path }) => path === 'a.png')).not.toHaveProperty(
      'file',
    );
  });

  it('is incomplete if a binary file becomes text', async ({ repo }) => {
    repo.write('a.dat', new Uint8Array([0xff, 0]));
    repo.commit('binary');
    repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    repo.write('a.dat', 'text\n');
    expect((await build(repo)).coverage).toBe('incomplete');
  });

  it('is complete up to the limit of a file', async ({ repo }) => {
    repo.write('a.txt', 'x'.repeat(MAX_FILE_BYTES));
    expect((await build(repo)).coverage).toBe('complete');
    repo.write('a.txt', 'x'.repeat(MAX_FILE_BYTES + 1));
    const { coverage, gaps } = await build(repo);
    expect(coverage).toBe('incomplete');
    expect(gaps).toEqual(['"a.txt" (excluded: too large)']);
  });

  it('is incomplete above the limit of the packet', async ({ repo }) => {
    const size = 200_000;
    // Each file counts twice: its content and its difference.
    const count = Math.ceil(MAX_PACKET_BYTES / (2 * size));
    for (let index = 0; index < count; index++) {
      repo.write(`a${index}.txt`, `${index}`.repeat(size));
    }
    const { coverage, gaps, changes } = await build(repo);
    expect(coverage).toBe('incomplete');
    expect(gaps).toEqual(['the packet is too large']);
    // Nothing is cut.
    const { files } = repo.packet();
    const last = changes.find(({ path }) => path === 'a0.txt');
    expect(files.get(last?.file ?? '')).toHaveLength(size);
  });
});
