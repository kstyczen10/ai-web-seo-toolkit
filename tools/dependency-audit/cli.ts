/**
 * Runs `npm audit` and applies the reviewed exceptions. Start with `npm run audit:deps`.
 * Exit codes: 0 passed, 1 findings or expired exceptions, 2 no reliable result.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  AuditInputError,
  evaluate,
  parseExceptions,
  parseFindings,
  parseLockfile,
  renderReport,
} from './evaluate.ts';

const ARGUMENTS = [
  'audit',
  '--package-lock-only',
  '--json',
  // Explicit, so that user settings or NODE_ENV cannot narrow the audit.
  '--audit-level=info',
  '--include=dev',
  '--include=optional',
  '--include=peer',
];

function runAudit(): { output: string; exitCode: number } {
  // Set by `npm run`. Starting npm through Node.js avoids a shell on Windows.
  const npm = process.env.npm_execpath;
  if (!npm) throw new AuditInputError('Start this with "npm run audit:deps"');
  const result = spawnSync(process.execPath, [npm, ...ARGUMENTS], {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status === null) {
    const reason = result.error?.message ?? `signal ${String(result.signal)}`;
    throw new AuditInputError(`npm audit did not finish: ${reason}`);
  }
  return { output: result.stdout, exitCode: result.status };
}

try {
  const lock = parseLockfile(readFileSync('package-lock.json', 'utf8'));
  const exceptions = parseExceptions(
    readFileSync('security/audit-exceptions.json', 'utf8'),
  );
  const { output, exitCode } = runAudit();
  const findings = parseFindings(output, exitCode, lock);
  const result = evaluate(findings, exceptions, new Date());
  console.log(renderReport(result));
  process.exitCode = result.passed ? 0 : 1;
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`Dependency audit has no reliable result: ${reason}`);
  process.exitCode = 2;
}
