import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseExceptions } from '../../tools/dependency-audit/evaluate.ts';

const root = new URL('../../', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), 'utf8');
const manifest = JSON.parse(read('package.json')) as {
  private?: boolean;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

describe('package policy', () => {
  it('cannot be published to npm by accident', () => {
    expect(manifest.private).toBe(true);
  });

  it('pins every direct dependency to an exact version', () => {
    const versions = Object.values({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    });
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it.each(['ignore-scripts=true', 'min-release-age=7', 'save-exact=true'])(
    'keeps %s in .npmrc',
    (setting) => {
      expect(read('.npmrc').split(/\r?\n/)).toContain(setting);
    },
  );

  it('runs the dependency audit in CI and does not ignore failures', () => {
    const workflow = read('.github/workflows/ci.yml');
    expect(workflow).toContain('run: npm run audit:deps');
    expect(workflow).not.toContain('continue-on-error');
  });

  it('keeps every committed vulnerability exception well-formed', () => {
    const exceptions = parseExceptions(read('security/audit-exceptions.json'));
    expect(exceptions.length).toBeLessThanOrEqual(9);
  });

  it('keeps SVGO disabled while its exceptions exist', () => {
    const sources = readdirSync(new URL('src/', root), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    const texts = [
      read('astro.config.mjs'),
      ...sources.map((path) => readFileSync(path, 'utf8')),
    ];
    expect(texts.filter((text) => /svgo/i.test(text))).toEqual([]);
  });
});
