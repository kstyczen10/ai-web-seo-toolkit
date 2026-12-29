/**
 * Scans the full history of the current repository:
 *   node tools/secret-scan/cli.ts <command that starts Gitleaks>
 * Exit codes: 0 no secrets, 1 possible secrets, 2 no reliable result.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findGitDir, runControl, ScanError, scanHistory } from './scan.ts';

// Without a handler, Node.js would stop at once and leave the copies behind.
// The running child process receives the signal too; the scan then fails.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    process.exitCode = 2;
  });
}

/** Creates a private folder and always deletes it. */
function withTemporaryFolder<T>(action: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'secret-scan-'));
  try {
    return action(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

try {
  const gitleaks = process.argv.slice(2);
  const result = withTemporaryFolder((folder) => {
    const control = join(folder, 'control');
    const project = join(folder, 'project');
    mkdirSync(control);
    mkdirSync(project);
    runControl(gitleaks, control);
    console.log('Control test: the invented token was found.');
    return scanHistory(findGitDir(process.cwd()), gitleaks, project);
  });
  console.log(
    `Scanned ${result.blobs} distinct file versions, ${result.bytes} bytes.`,
  );
  for (const { rule, blob, path, line } of result.findings) {
    // JSON.stringify keeps control characters in a path out of the log.
    console.log(`- ${rule} in ${JSON.stringify(path)}, line ${line}`);
    console.log(`  Git blob ${blob}`);
  }
  const found = result.findings.length > 0;
  console.log(found ? 'Result: FAILED, possible secrets' : 'Result: PASSED');
  process.exitCode = found ? 1 : 0;
} catch (error) {
  // Other errors can quote file content, so only their type is shown.
  const reason =
    error instanceof ScanError ? error.message : 'unexpected internal error';
  console.error(`Secret scan has no reliable result: ${reason}`);
  process.exitCode = 2;
}

// The scan above blocks the event loop. One turn lets a waiting signal set the
// exit code before the process ends.
await new Promise((resolve) => setImmediate(resolve));
