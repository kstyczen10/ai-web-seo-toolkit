import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseExceptions } from '../../tools/dependency-audit/evaluate.ts';
import { brokenLinks, imports, withoutCode } from '../helpers/markdown.ts';

const root = new URL('../../', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), 'utf8');
const headings = (text: string) =>
  [...text.matchAll(/^## (.+)$/gm)].map((match) => match[1]);

// Exact names from Git, so that a wrong letter case also fails on Windows.
const files = new Set(
  execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: fileURLToPath(root), encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean),
);
const markdownFiles = [...files].filter((name) => name.endsWith('.md'));

describe('markdown helpers', () => {
  const listed = new Set(['README.md', 'docs/a.md', 'docs/adr/0001.md']);

  it.each(['a.md', 'a.md#part', '../README.md', 'adr/', 'adr/0001.md'])(
    'accepts the link %s',
    (target) => {
      expect(brokenLinks('docs/b.md', `[x](${target})`, listed)).toEqual([]);
    },
  );

  it.each(['A.md', 'missing.md', 'ad/', '../docs/missing.md#part'])(
    'reports the link %s',
    (target) => {
      expect(brokenLinks('docs/b.md', `[x](${target})`, listed)).toEqual([
        target,
      ]);
    },
  );

  it('ignores web addresses, anchors and code', () => {
    const text =
      '[x](https://example.com) [x](#here) `[x](no.md)`\n```md\n[x](no.md)\n@no.md\n```\n';
    expect(brokenLinks('a.md', text, listed)).toEqual([]);
    expect(imports(text)).toEqual([]);
  });

  it('finds imports, but not email addresses', () => {
    expect(imports('@A.md\ntext @docs/b.md, me@example.com')).toEqual([
      'A.md',
      'docs/b.md,',
    ]);
  });
});

describe('documentation', () => {
  it('is found', () => {
    expect(markdownFiles).toContain('AGENTS.md');
    expect(markdownFiles.length).toBeGreaterThan(15);
  });

  it.each(markdownFiles)('%s has no broken relative links', (name) => {
    expect(brokenLinks(name, read(name), files)).toEqual([]);
  });
});

describe('agent instructions', () => {
  const agents = read('AGENTS.md');
  const claude = read('CLAUDE.md');

  it('load AGENTS.md through CLAUDE.md, and nothing else', () => {
    expect(claude.split(/\r?\n/)[0]).toBe('@AGENTS.md');
    expect(imports(claude)).toEqual(['AGENTS.md']);
    expect(imports(agents)).toEqual([]);
  });

  it('stay below 200 lines together', () => {
    const lines = `${agents}${claude}`.split('\n').length;
    expect(lines).toBeLessThan(200);
  });

  it('name only npm scripts that exist', () => {
    const { scripts } = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
    };
    const named = [...`${agents}${claude}`.matchAll(/npm run ([\w:-]+)/g)].map(
      (match) => match[1] ?? '',
    );
    expect(named).toContain('verify');
    expect(named.filter((name) => !(name in scripts))).toEqual([]);
  });
});

describe('architecture decisions', () => {
  const records = [...files]
    .filter((name) => /^docs\/adr\/\d/.test(name))
    .sort();

  it('are numbered without gaps', () => {
    expect(records.map((name) => name.slice(9, 13))).toEqual(
      records.map((_, index) => String(index + 1).padStart(4, '0')),
    );
  });

  it.each(records)('%s follows the template', (name) => {
    const text = read(name);
    expect(text).toMatch(new RegExp(`^# ADR-${name.slice(9, 13)}: \\S`));
    expect(text).toMatch(
      /^- Status: (Proposed|Accepted|Superseded by \S.*)\n- Date: \d{4}-\d{2}-\d{2}$/m,
    );
    expect(headings(text)).toEqual(
      expect.arrayContaining(headings(read('docs/adr/TEMPLATE.md'))),
    );
    expect(withoutCode(text)).not.toMatch(/<[A-Z]/);
  });
});

describe('specification templates', () => {
  const template = (name: string) => read(`specs/_template/${name}.md`);

  it.each(['spec', 'plan', 'tasks'])('%s starts unapproved', (name) => {
    expect(template(name)).toMatch(/^- Status: Draft$/m);
    expect(headings(template(name)).at(-1)).toBe('Approval');
    expect(template(name)).toMatch(/^## Approval\n\n- Not approved\. /m);
  });

  it('connect tasks and checks to criteria and requirements', () => {
    expect(template('spec')).toMatch(/^- REQ-1: /m);
    expect(template('spec')).toMatch(/^- AC-1 \(REQ-1\): /m);
    expect(template('plan')).toMatch(/^- AC-1: /m);
    expect(template('tasks')).toMatch(/^- \[ \] T-1 \(AC-1\): /m);
  });
});

describe('deadline for the vulnerability exceptions', () => {
  it('is in the roadmap, 1 to 14 days before the first one expires', () => {
    const expiry = parseExceptions(read('security/audit-exceptions.json'))
      .map((exception) => exception.expires)
      .sort()[0];
    if (expiry === undefined) return; // No exceptions left, nothing to review.

    const review = /^\| (\d{4}-\d{2}-\d{2}) \| Review the \[vuln/m.exec(
      read('docs/roadmap.md'),
    )?.[1];
    const days = (Date.parse(expiry) - Date.parse(review ?? '')) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(1);
    expect(days).toBeLessThanOrEqual(14);
  });
});
