/**
 * Review evidence for a change (docs/adr/0010):
 *   node tools/review-packet/cli.ts build --criteria <file>
 *       [--accept-personal-data <fingerprint>] [--gitleaks <program> ...]
 *   node tools/review-packet/cli.ts check
 * Exit codes: 0 passed, 1 not passed, 2 no reliable result.
 */
import { resolve } from 'node:path';

const PROGRAM = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
const LIMIT =
  'This result is evidence for the owner, not an approval. Checksums show unchanged content; recorded words of the owner are not verified.';

// Without a handler, Node.js would stop at once and leave copies behind.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => process.exit(2));
}

/** Keeps control characters of a report out of the terminal. */
const quote = (text: string) => JSON.stringify(text);

class UsageError extends Error {}

function readBuildOptions(args: string[]) {
  let criteria: string | undefined;
  let acceptPersonalData: string | undefined;
  let gitleaks = [resolve('.tools/gitleaks', PROGRAM)];
  while (args.length > 0) {
    const name = args.shift();
    if (name === '--gitleaks' && args.length > 0) gitleaks = args.splice(0);
    else if (name === '--criteria') criteria = args.shift();
    else if (name === '--accept-personal-data') {
      acceptPersonalData = args.shift();
    } else throw new UsageError('unknown argument');
  }
  if (!criteria) throw new UsageError('--criteria <file> is missing');
  return {
    criteria: criteria.replaceAll('\\', '/').replace(/^\.\//, ''),
    acceptPersonalData,
    gitleaks,
  };
}

async function build(args: string[]): Promise<number> {
  const options = readBuildOptions(args);
  const { buildPacket } = await import('./packet.ts');
  const result = await buildPacket({ project: process.cwd(), ...options });
  if (!result.built) {
    console.error('No packet was built:');
    for (const problem of result.problems) console.error(`- ${problem}`);
    if (result.fingerprint) {
      console.error(
        `Only the owner can accept possible personal data: --accept-personal-data ${result.fingerprint}`,
      );
    }
    return 1;
  }
  const { id, manifest, checks } = result.packet;
  const failed = checks.filter(({ passed }) => !passed);
  console.log(`Packet: ${id}`);
  console.log(`Changed files: ${manifest.changes.length}`);
  console.log(`Coverage: ${manifest.coverage}`);
  for (const gap of manifest.gaps) console.log(`- Not covered: ${gap}`);
  for (const path of manifest.partlyStaged) {
    console.log(`- Staged content differs from the working file: ${path}`);
  }
  for (const { path, state } of manifest.criteria) {
    console.log(`Acceptance criteria: ${path} (${state})`);
  }
  for (const { name } of failed) console.log(`- Check failed: ${name}`);
  return manifest.coverage === 'complete' && failed.length === 0 ? 0 : 1;
}

async function check(args: string[]): Promise<number> {
  if (args.length > 0) throw new UsageError('unknown argument');
  const { checkReview } = await import('./check.ts');
  const outcome = checkReview(process.cwd());
  const words = ['PASSED', 'NOT PASSED', 'NO RELIABLE RESULT'];
  console.log(`Review: ${words[outcome.code]}`);
  if (outcome.packetId) console.log(`Packet: ${outcome.packetId}`);
  for (const problem of outcome.problems) console.log(`- ${problem}`);
  for (const note of outcome.notes) console.log(`Note: ${note}`);
  for (const finding of outcome.findings) {
    console.log(
      [
        `Finding ${finding.key} [${finding.severity}, ${quote(finding.category)}]`,
        `  ${finding.reviewer}, ${finding.isCurrent ? 'current' : 'earlier'} packet, ${finding.verification}`,
        `  ${quote(finding.path)}, line ${finding.line ?? 'none'}`,
        `  ${finding.evidence.kind}: ${quote(finding.evidence.text)}`,
        `  Recommendation: ${quote(finding.recommendation)}`,
      ].join('\n'),
    );
  }
  console.log(LIMIT);
  return outcome.code;
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'build') process.exitCode = await build(args);
  else if (command === 'check') process.exitCode = await check(args);
  else throw new UsageError('use "build" or "check"');
} catch (error) {
  // Other errors can quote file content, so only their type is shown.
  const known = ['ReviewError', 'ScanError', 'CheckError', 'UsageError'];
  const isKnown =
    error instanceof Error && known.includes(error.constructor.name);
  const reason = isKnown ? error.message : 'unexpected internal error';
  console.error(`No reliable result: ${reason}`);
  process.exitCode = 2;
}
