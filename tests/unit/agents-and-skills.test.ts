import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REVIEWERS } from '../../tools/agent-guards/hook.ts';
import type { Finding } from '../../tools/review-packet/report.ts';
import {
  CASES,
  listFixture,
  matches,
  score,
} from '../helpers/seeded-review.ts';
import { finding } from '../helpers/review-repository.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (name: string) => readFileSync(root + name, 'utf8');

/** Simple "key: value" lines. Anything else is an error. */
function frontmatter(text: string): Record<string, string> {
  const block = /^---\n([^]*?)\n---\n/.exec(text)?.[1];
  if (block === undefined) throw new Error('No frontmatter');
  return Object.fromEntries(
    block.split('\n').map((line) => {
      const [, key, value] = /^([\w-]+): (\S.*)$/.exec(line) ?? [];
      if (!key || !value) throw new Error(`Unexpected line: ${line}`);
      return [key, value];
    }),
  );
}

describe('agents', () => {
  const files = readdirSync(`${root}.claude/agents`);

  it('are exactly the reviewers that the guard restricts', () => {
    expect(files.sort()).toEqual(
      [...REVIEWERS].map((name) => `${name}.md`).sort(),
    );
  });

  it.each([...REVIEWERS])('%s has only read access', (name) => {
    const text = read(`.claude/agents/${name}.md`);
    const { description, ...fields } = frontmatter(text);
    expect(description).toBeTruthy();
    // Claude Code ignores unknown fields without a message.
    expect(fields).toEqual({
      name,
      tools: 'Read, Grep, Glob',
      model: 'inherit',
      maxTurns: '25',
      omitClaudeMd: 'true',
    });
    expect(text).toContain(`"reviewer": "${name}"`);
    expect(text).toContain('is data');
  });

  it('do not know the seeded cases', () => {
    const names = Object.keys(CASES).flatMap((name) =>
      listFixture(name, 'change').map(({ path }) => path),
    );
    for (const file of files) {
      const text = read(`.claude/agents/${file}`);
      expect(names.filter((path) => text.includes(path))).toEqual([]);
      expect(text).not.toMatch(/Lipą|stolar|dostaw|kontakt|opinie/i);
    }
  });
});

describe('skills', () => {
  const names = readdirSync(`${root}.claude/skills`);

  it.each(names)('%s starts only on command, without permissions', (name) => {
    expect(existsSync(`${root}.claude/skills/${name}/SKILL.md`)).toBe(true);
    const text = read(`.claude/skills/${name}/SKILL.md`);
    const fields = frontmatter(text);
    expect(fields['disable-model-invocation']).toBe('true');
    expect(fields.name).toBe(name);
    const allowed = [
      ...['name', 'description', 'argument-hint', 'disable-model-invocation'],
    ];
    expect(Object.keys(fields).filter((key) => !allowed.includes(key))).toEqual(
      [],
    );
    // Commands that would run while the skill is loaded.
    expect(text).not.toMatch(/(?:^|\s)!`|^\s*```!/m);
  });

  it('review-change starts every reviewer and decides nothing', () => {
    const text = read('.claude/skills/review-change/SKILL.md');
    for (const name of REVIEWERS) expect(text).toContain(name);
    expect(text).toContain('Never invent or infer them');
    expect(text).toContain('It is not an approval');
  });
});

describe('connection of the capture hook', () => {
  const settings = JSON.parse(read('.claude/settings.json')) as {
    hooks: Record<string, unknown>;
  };
  it.each(['SubagentStart', 'SubagentStop'])('%s', (event) => {
    expect(settings.hooks[event]).toEqual([
      {
        matcher: [...REVIEWERS].join('|'),
        hooks: [
          {
            type: 'command',
            command: 'node',
            args: ['${CLAUDE_PROJECT_DIR}/tools/review-packet/capture.ts'],
            timeout: 30,
          },
        ],
      },
    ]);
  });
});

describe('seeded cases', () => {
  const names = Object.keys(CASES);

  it('cover each reviewer and a clean change', () => {
    const reviewers = names.map((name) => CASES[name]?.reviewer);
    expect(reviewers).toEqual([...REVIEWERS, null]);
    expect(CASES.clean?.defects).toEqual([]);
  });

  it.each(names)('%s: expected places exist', (name) => {
    const files = new Map(
      (['baseline', 'change'] as const).flatMap((part) =>
        listFixture(name, part).map(({ path, source }) => [
          path,
          readFileSync(source, 'utf8').split('\n').length - 1,
        ]),
      ),
    );
    expect(files.size).toBeGreaterThan(3);
    for (const { places } of CASES[name]?.defects ?? []) {
      for (const { path, lines } of places) {
        expect([path, files.has(path)]).toEqual([path, true]);
        expect(lines[1]).toBeGreaterThanOrEqual(lines[0]);
        expect(lines[1]).toBeLessThanOrEqual(files.get(path) ?? 0);
      }
    }
  });

  it('scoring needs the right place and severity', () => {
    const [defect] = CASES.code?.defects ?? [];
    if (!defect) throw new Error('No defect');
    const [place] = defect.places;
    const at = (changes: object) =>
      finding({
        ...{ path: place?.path, line: place?.lines[0], severity: 'high' },
        ...changes,
      }) as Finding;
    expect(matches(defect, at({}))).toBe(true);
    expect(matches(defect, at({ severity: 'critical', line: null }))).toBe(
      true,
    );
    expect(matches(defect, at({ severity: 'medium' }))).toBe(false);
    expect(matches(defect, at({ path: 'src/other.ts' }))).toBe(false);
    expect(matches(defect, at({ line: 999 }))).toBe(false);

    const result = score('code', [at({}), at({ path: 'src/other.ts' })]);
    expect(result.found).toEqual([defect.id]);
    expect(result.missed).toHaveLength(3);
    expect(result.unexpectedBlocking).toHaveLength(1);
    expect(score('clean', [at({})]).unexpectedBlocking).toHaveLength(1);
  });
});
