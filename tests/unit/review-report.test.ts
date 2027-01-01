import { describe, expect, it } from 'vitest';
import type { Packet } from '../../tools/review-packet/packet.ts';
import {
  compareReport,
  parseReport,
  ReportError,
} from '../../tools/review-packet/report.ts';
import { finding } from '../helpers/review-repository.ts';

const packet = {
  id: 'a'.repeat(64),
  manifest: {
    coverage: 'complete',
    changes: [
      { kind: 'modified', path: 'src/a.ts', file: 'files/001.txt' },
      { kind: 'deleted', path: 'src/gone.ts' },
    ],
    criteria: [{ path: 'spec.md', previous: 'context/001.txt' }],
    rules: [],
  },
  files: new Map(
    Object.entries({
      'files/001.txt': 'export const a = 2;\nexport const b = 3;\n',
      'context/001.txt': '- AC-1: Text\n',
      'changes.diff':
        '-export const a = 1;\n+export const a = 2;\n export const b = 3;\n-gone();\n',
    }).map(([name, text]) => [name, Buffer.from(text)]),
  ),
} as unknown as Packet;
const expected = { reviewer: 'code-reviewer', attempt: 'x1' };

const report = (changes: object = {}) => ({
  ...{ version: 1, packetId: packet.id, ...expected },
  ...{ reviewed: ['src/a.ts', 'src/gone.ts'], notReviewed: [] },
  ...{ findings: [finding()], verdict: 'no-blocking-findings' },
  ...changes,
});
const judge = (value: unknown, target = packet) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  compareReport(parseReport(text), target, expected);
};
const withFinding = (changes: object, verdict = 'no-blocking-findings') =>
  report({ findings: [finding(changes)], verdict });
const quote = (text: string) => ({ evidence: { kind: 'quote', text } });

describe('review report', () => {
  it.each([
    ['a plain object', JSON.stringify(report())],
    ['one code block', `\`\`\`json\n${JSON.stringify(report())}\n\`\`\``],
    ['no findings', report({ findings: [] })],
    ['a deleted line', withFinding(quote('export const a = 1;'))],
    [
      'a quote over two lines',
      withFinding(quote('const a = 2;\n  export const b')),
    ],
    [
      'a deleted file',
      withFinding({ path: 'src/gone.ts', ...quote('gone();') }),
    ],
    [
      'something missing',
      withFinding({
        ...{ path: 'spec.md', line: null },
        evidence: { kind: 'missing', text: 'No test.' },
      }),
    ],
    [
      'a blocking finding',
      withFinding({ severity: 'critical' }, 'blocking-findings'),
    ],
    [
      'an unread file',
      report({
        reviewed: ['src/a.ts'],
        notReviewed: [{ path: 'src/gone.ts', reason: 'Turns used.' }],
        verdict: 'incomplete',
      }),
    ],
  ])('accepts %s', (_, value) => {
    expect(() => judge(value)).not.toThrow();
  });

  const without = (key: string) =>
    Object.fromEntries(
      Object.entries(report()).filter(([name]) => name !== key),
    );
  it.each<[string, unknown]>([
    ['text before', `Here it is: ${JSON.stringify(report())}`],
    ['text after', `${JSON.stringify(report())}\nDone.`],
    ['two objects', JSON.stringify(report()).repeat(2)],
    [
      'two blocks',
      `\`\`\`json\n${JSON.stringify(report())}\n\`\`\`\n`.repeat(2),
    ],
    ['no JSON', 'No findings.'],
    ['an empty message', ''],
    ['a list', [report()]],
    ['null', 'null'],
    ['a too long text', JSON.stringify(report()) + ' '.repeat(200_000)],
    ...Object.keys(report()).map((key): [string, unknown] => [
      `the missing field ${key}`,
      without(key),
    ]),
    ['an unknown field', report({ approved: true })],
    ['another version', report({ version: 2 })],
    ['another packet', report({ packetId: 'b'.repeat(64) })],
    ['another reviewer', report({ reviewer: 'qa-reviewer' })],
    ['another attempt', report({ attempt: 'x2' })],
    ['a missing file', report({ reviewed: ['src/a.ts'] })],
    [
      'an additional file',
      report({ reviewed: ['src/a.ts', 'src/gone.ts', 'x'] }),
    ],
    [
      'a repeated file',
      report({ reviewed: ['src/a.ts', 'src/a.ts', 'src/gone.ts'] }),
    ],
    [
      'an unread file without reason',
      report({
        reviewed: ['src/a.ts'],
        notReviewed: [{ path: 'src/gone.ts' }],
        verdict: 'incomplete',
      }),
    ],
    ['an unknown path', withFinding({ path: 'src/b.ts' })],
    ['a line that does not exist', withFinding({ line: 99 })],
    ['line 0', withFinding({ line: 0 })],
    ['a line as text', withFinding({ line: '1' })],
    ['an invented quote', withFinding(quote('export const c'))],
    ['an empty quote', withFinding(quote(' '))],
    ['an unknown severity', withFinding({ severity: 'info' })],
    ['an unknown field in a finding', withFinding({ note: 'x' })],
    ['an unsafe id', withFinding({ id: '../x' })],
    ['a repeated id', report({ findings: [finding(), finding()] })],
    ['a verdict that hides a finding', withFinding({ severity: 'high' })],
    [
      'a verdict without a finding',
      report({ findings: [], verdict: 'blocking-findings' }),
    ],
    ['an unknown verdict', report({ verdict: 'approved' })],
  ])('rejects %s', (_, value) => {
    expect(() => judge(value)).toThrow(ReportError);
  });

  it('cannot be complete if the packet is not', () => {
    const { manifest } = packet;
    const incomplete = {
      ...packet,
      manifest: { ...manifest, coverage: 'incomplete' },
    } as Packet;
    expect(() => judge(report(), incomplete)).toThrow(ReportError);
    expect(() =>
      judge(report({ verdict: 'incomplete' }), incomplete),
    ).not.toThrow();
  });

  it('cannot list an excluded file as reviewed', () => {
    const changes = [
      { path: 'src/a.ts', file: 'files/001.txt' },
      { path: 'src/gone.ts', excluded: 'excluded: not text' },
    ];
    const target = {
      ...packet,
      manifest: { ...packet.manifest, changes, coverage: 'incomplete' },
    } as unknown as Packet;
    expect(() => judge(report({ verdict: 'incomplete' }), target)).toThrow(
      'not in the packet',
    );
  });

  it('error messages contain no text of the report', () => {
    try {
      judge(withFinding(quote('PRIVATE')));
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain('PRIVATE');
    }
  });
});
