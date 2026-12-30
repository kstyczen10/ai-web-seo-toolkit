/**
 * Checks the staged content before a commit (docs/adr/0009):
 *   node tools/pre-commit/cli.ts [command that starts Gitleaks]
 * Exit codes: 0 commit allowed, 1 problems found, 2 no reliable result.
 */
import { resolve } from 'node:path';
import { ScanError } from '../secret-scan/scan.ts';
import { CheckError, currentBranch, listStagedFiles } from './staged.ts';

const PROGRAM = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';

// Without a handler, Node.js would stop at once and leave copies behind.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => process.exit(2));
}

try {
  // Loaded here, so that missing packages also give "no reliable result".
  const { checkBranch, checkNames, checkSecrets, checkText } =
    await import('./check.ts');
  const files = listStagedFiles();
  const problems = [...checkBranch(currentBranch()), ...checkNames(files)];
  // Forbidden files are not opened.
  if (problems.length === 0 && files.length > 0) {
    const given = process.argv.slice(2);
    const gitleaks =
      given.length > 0 ? given : [resolve('.tools/gitleaks', PROGRAM)];
    problems.push(
      ...checkSecrets(files, gitleaks),
      ...(await checkText(files)),
    );
  }
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length > 0) console.error('Commit stopped: see the list above.');
  process.exitCode = problems.length > 0 ? 1 : 0;
} catch (error) {
  // Other errors can quote file content, so only their type is shown.
  const isKnown = error instanceof CheckError || error instanceof ScanError;
  const reason = isKnown ? error.message : 'unexpected internal error';
  console.error(`Commit stopped, no reliable result: ${reason}`);
  process.exitCode = 2;
}
