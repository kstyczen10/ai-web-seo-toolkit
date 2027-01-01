import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it as base } from 'vitest';
import {
  findPersonalData,
  isPesel,
} from '../../tools/review-packet/sensitive.ts';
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

const hasPacket = (repo: TestRepository) =>
  existsSync(join(repo.project, 'build/review/packet'));

// Put together here, so that this file contains no complete value.
const MAIL = ['jan.kowalski', 'firma.pl'].join('@');
const PESEL = ['440514', '01359'].join('');
const PHONE = ['601', '234', '567'];
const search = (text: string) =>
  findPersonalData(new Map([['a.txt', Buffer.from(text)]]));

describe('personal data', options, () => {
  it.for([
    [`Kontakt: ${MAIL}`, 'email address'],
    [`tel. ${PHONE.join(' ')}`, 'phone number'],
    [`tel: ${PHONE.join('')}`, 'phone number'],
    [`href="tel:+48${PHONE.join('')}"`, 'phone number'],
    [`0048 ${PHONE.join('-')}`, 'phone number'],
    [`(32) ${['271', '00', '11'].join(' ')}`, 'phone number'],
    [`PESEL ${PESEL}`, 'PESEL number'],
  ])('finds %s', ([text = '', kind]) => {
    expect(search(text).hits).toEqual([{ file: 'a.txt', line: 1, kind }]);
  });

  it.for([
    'biuro@stolarnia.example and a@example.com',
    'noreply@anthropic.com, 1+user@users.noreply.github.com',
    'git@github.com:owner/name.git',
    'logo@2x.png, eslint@10.17.0',
    'Version 26.15.1, 2026-12-31, 1440 px, 12345678901',
    'index 4405140135944051401359abcdef440514013594405140..0000',
    '100000000 and 123456789',
    '52863839642',
  ])('ignores %s', (text) => {
    expect(search(text).hits).toEqual([]);
  });

  it('checks digits and date of a PESEL number', () => {
    expect(isPesel(PESEL)).toBe(true);
    expect(isPesel('44051401358')).toBe(false);
    expect(isPesel('00000000000')).toBe(false);
    expect(isPesel('4405140135')).toBe(false);
  });

  it('reads a very long line quickly', () => {
    const started = performance.now();
    search('a'.repeat(1_000_000));
    search('1 '.repeat(500_000));
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('accepts exactly the shown places and values', async ({ repo }) => {
    repo.write('contact.txt', `${MAIL}\n`);
    const refused = await repo.build();
    if (refused.built) throw new Error('The packet was built');
    expect(refused.problems.join()).toContain('email address');
    expect(JSON.stringify(refused)).not.toContain(MAIL);
    expect(hasPacket(repo)).toBe(false);
    const acceptPersonalData = refused.fingerprint;
    expect(await repo.build({ acceptPersonalData })).toMatchObject({
      built: true,
    });
    expect(repo.packet().manifest.acceptedPersonalData).toBeGreaterThan(0);

    repo.write('contact.txt', `${MAIL}\nx${MAIL}\n`);
    expect(await repo.build({ acceptPersonalData })).toMatchObject({
      built: false,
    });
  });
});
