/**
 * Stands in for Gitleaks in the tests. Like the real program, it skips some
 * files by name or type and exits with the code from `--exit-code`.
 * FAKE_FAULT makes the scan of the project, not the control test, go wrong.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const folder = args.at(-1) ?? '';
const reportPath = option('--report-path') ?? '';
const isControl = /control/.test(reportPath);
const fault = isControl ? undefined : process.env.FAKE_FAULT;

if (args[0] === 'version') {
  console.log(process.env.FAKE_VERSION ?? '8.30.1');
  process.exit(0);
}
if (process.env.GITLEAKS_CONFIG) process.exit(1);
if (fault === 'crash') process.exit(1);
if (fault === 'signal') process.kill(process.ppid, 'SIGTERM');

let bytes = 0;
const findings: Record<string, string | number>[] = [];
for (const name of readdirSync(folder)) {
  const file = join(folder, name);
  const content = readFileSync(file, 'latin1');
  if (name === 'package-lock.json' || content.startsWith('%PDF-')) continue;
  bytes += content.length;
  content.split('\n').forEach((line, index) => {
    if (!/ghp_[A-Za-z0-9]{36}/.test(line)) return;
    findings.push({ RuleID: 'github-pat', File: file, StartLine: index + 1 });
    // The real program could print a value by mistake. It must not be relayed.
    console.log(line);
    console.error(line);
  });
}

if (process.env.FAKE_FAULT === 'blind') findings.length = 0;
if (fault === 'skipped bytes') bytes -= 1;
if (fault === 'invalid report') writeFileSync(reportPath, '[{');
else if (fault !== 'no report') {
  writeFileSync(reportPath, JSON.stringify(findings));
}
if (fault !== 'no byte count') console.error(`INF scanned ~${bytes} bytes`);

const leaks = findings.length > 0 && fault !== 'hidden leak';
process.exitCode = leaks ? Number(option('--exit-code')) : 0;
if (fault === 'partial scan') process.exitCode = 1;
