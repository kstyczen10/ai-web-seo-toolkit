/**
 * Searches everything that reviewers can see for secrets and personal data.
 * Results name a place and a kind. They never contain the value.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkVersion } from '../pre-commit/check.ts';
import {
  cleanEnvironment,
  runControl,
  scanBlobs,
} from '../secret-scan/scan.ts';
import { ReviewError } from './snapshot.ts';

/** Files of the packet: name and content. */
export type PacketFiles = ReadonlyMap<string, Buffer>;

export interface Hit {
  file: string;
  line: number;
  kind: string;
}

function git(gitDir: string, args: string[], input: string | Buffer = '') {
  const { error, status, stdout } = spawnSync(
    'git',
    [`--git-dir=${gitDir}`, ...args],
    { input, env: cleanEnvironment(), timeout: 60_000 },
  );
  if (error || status !== 0) throw new ReviewError(`git ${args[0]} failed`);
  return stdout.toString('utf8').trim();
}

/** Uses the same program, control test and byte count as the other scans. */
export function findSecrets(
  files: PacketFiles,
  gitleaks: readonly string[],
): Hit[] {
  checkVersion(gitleaks);
  const folder = mkdtempSync(join(tmpdir(), 'review-scan-'));
  try {
    const control = join(folder, 'control');
    const scan = join(folder, 'scan');
    const gitDir = join(folder, 'packet.git');
    mkdirSync(control);
    mkdirSync(scan);
    runControl(gitleaks, control);
    git(gitDir, ['init', '--quiet', '--bare', '--template=', gitDir]);
    // Git reads the content from numbered copies in the temporary folder.
    const entries = [...files];
    const copies = entries.map(([, content], index) => {
      const copy = join(folder, `${index}.txt`);
      writeFileSync(copy, content, { flag: 'wx', mode: 0o600 });
      return `${copy}\n`;
    });
    const store = ['hash-object', '-w', '--no-filters', '--stdin-paths'];
    const ids = git(gitDir, store, copies.join('')).split(/\r?\n/);
    const blobs = new Map(
      entries.map(([path, content], index) => {
        const id = ids[index] ?? '';
        return [id, { id, size: content.length, path }];
      }),
    );
    const { findings } = scanBlobs(gitDir, [...blobs.values()], gitleaks, scan);
    return findings.map(({ path, line, rule }) => ({
      file: path,
      line,
      kind: `possible secret (${rule})`,
    }));
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

const EMAIL =
  /(?<![\w.%+-])[\w.%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})(?![a-z0-9-])/gi;
/** Domains reserved for examples, and file names such as "logo@2x.png". */
const NO_PERSON =
  /(?:^|\.)(?:example(?:\.(?:com|net|org))?|invalid|test|localhost|noreply\.github\.com)$|\.(?:png|jpe?g|webp|avif|gif|svg)$/i;
const NO_PERSON_NAME = /^(?:.*no-?reply|git)@/i;
/** Polish numbers with a prefix, in groups, or after a word such as "tel". */
const PHONE =
  /(?<![\w.+-])(?:(?:\+|00)48[ -]?(?:\d[ -]?){8}\d|\d{3}([ -])\d{3}\1\d{3}|\(?\d{2}\)?[ -]\d{3}[ -]\d{2}[ -]\d{2}|(?<=(?:tel|phone|telefon|kom)[.:="' ]{1,4})\d{9})(?![\w-]|\.\d)/gi;
const PESEL = /(?<![\w.-])\d{11}(?![\w-]|\.\d)/g;

/** Check digit and date of birth, so that other long numbers do not match. */
export function isPesel(text: string): boolean {
  const digits = [...text].map(Number);
  const weights = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3, 1];
  const sum = weights.reduce(
    (total, weight, index) => total + weight * (digits[index] ?? 0),
    0,
  );
  const month = Number(text.slice(2, 4)) % 20;
  const day = Number(text.slice(4, 6));
  return (
    digits.length === 11 &&
    sum % 10 === 0 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31
  );
}

export interface PersonalData {
  hits: Hit[];
  /** Identifies exactly these values in exactly these places. */
  fingerprint: string;
}

export function findPersonalData(files: PacketFiles): PersonalData {
  const hits: Hit[] = [];
  const hash = createHash('sha256');
  for (const [file, content] of files) {
    content
      .toString('utf8')
      .split('\n')
      .forEach((text, index) => {
        const add = (kind: string, value: string) => {
          hits.push({ file, line: index + 1, kind });
          hash.update(JSON.stringify([file, index + 1, kind, value]));
        };
        for (const [value, domain = ''] of text.matchAll(EMAIL)) {
          if (!NO_PERSON.test(domain) && !NO_PERSON_NAME.test(value)) {
            add('email address', value);
          }
        }
        for (const [value] of text.matchAll(PHONE)) add('phone number', value);
        for (const [value] of text.matchAll(PESEL)) {
          if (isPesel(value)) add('PESEL number', value);
        }
      });
  }
  return { hits, fingerprint: hash.digest('hex').slice(0, 16) };
}
