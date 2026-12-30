/** Decides about commands that the shell parser could read completely. */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import type { Decision } from './hook.ts';
import { ask, GuardError, PASS, refuse, strictest } from './hook.ts';
import type { Access, Place } from './path-policy.ts';
import {
  hasWildcard,
  isProtected,
  isSecret,
  judgePath,
  judgeWildcard,
  patternMatchesSecret,
  withoutLinks,
} from './path-policy.ts';
import type { Command, Dialect, Word } from './shell-parser.ts';
import { parseShell } from './shell-parser.ts';

export interface Context extends Place {
  dialect: Dialect;
  /** Another command changed the folder, so relative paths are uncertain. */
  moved: boolean;
}

const set = (names: string) => new Set(names.split(' '));

const MAX_NESTED_SHELLS = 3;
/** Variables that change which programs run, or how they behave. */
const RISKY_VARIABLES =
  /^(?:PATH|IFS|ENV|BASH_ENV|BASHOPTS|SHELLOPTS|PROMPT_COMMAND|PS4|HOME|EDITOR|VISUAL|PAGER|NODE_.*|GIT_.*|GH_.*|GITHUB_.*|GITLEAKS_.*|LD_.*|DYLD_.*|NPM_.*|RIPGREP_.*|LESS.*|CLAUDE.*|PYTHON.*)$/i;

const NETWORK = set(
  'curl wget http https httpie aria2c nc ncat netcat socat telnet ftp sftp scp ssh rsync lftp tftp invoke-webrequest iwr invoke-restmethod irm start-bitstransfer bitsadmin certutil',
);
const DEPLOYMENT = set(
  'wrangler netlify ntl vercel vc gh-pages surge firebase flyctl fly heroku aws az gcloud terraform kubectl docker podman',
);
const INSTALLERS = set(
  'yarn yarnpkg pnpm pnpx bun bunx deno corepack pip pip3 pipx uv uvx gem cargo go apt apt-get brew winget choco scoop msiexec',
);
const SYSTEM = set(
  'sudo doas su runas gsudo start-process saps start invoke-item ii invoke-command icm invoke-expression iex eval exec source . alias set-alias sal new-alias nal export declare typeset readonly local unset trap shopt enable hash builtin cmd wsl reg regedit schtasks at crontab net sc wmic mshta rundll32 regsvr32 cscript wscript add-type new-object import-module set-executionpolicy set-item set-itemproperty sp new-itemproperty clear-item register-scheduledtask new-service set-service format printenv diskpart dd mkfs shred unlink chown takeown icacls setx xargs parallel foreach-object foreach where-object claude nice stdbuf setsid watch script busybox winpty',
);
const PRINTERS = set('echo printf write-output write-host');
/** Programs that only read, apart from the options checked below. */
const READERS = set(
  'ls dir cat head tail less more wc cut diff cmp grep egrep fgrep rg find stat file du df pwd which where type command basename dirname realpath readlink date test [ true false : sleep sha256sum shasum cd pushd popd get-content gc get-childitem gci get-item gi select-string sls select-object select measure-object sort-object format-table ft format-list fl out-string out-null test-path resolve-path get-location gl get-date get-command gcm get-filehash compare-object set-location sl join-path split-path exit wait',
);
/** These readers print names, dates or their input, but no file content. */
const NAMES_ONLY = set(
  'test [ true false : sleep basename dirname which where command pwd exit wait get-date get-command gcm get-location gl join-path split-path test-path select-object select measure-object sort-object format-table ft format-list fl out-string out-null',
);
/** PowerShell passes files, not only names, from these to the next command. */
const FILE_SOURCES = set(
  'ls dir get-childitem gci get-item gi resolve-path select-string sls',
);
/** Programs that change files. Any program not listed here needs the owner. */
const WRITERS = set(
  'cp copy copy-item cpi mv move move-item mi ren rename-item rni mkdir md touch tee tee-object sort uniq new-item ni set-content add-content ac out-file clear-content',
);
/**
 * Checks that run without a question. The owner reviews changes of package.json
 * and of these files. Any other argument could load unreviewed code.
 */
export const REVIEWED_SCRIPTS = set(
  'verify format:check lint check test:unit build audit:deps',
);
export const REVIEWED_PROGRAMS = set('tools/dependency-audit/cli.ts');
const REVIEWED_NPX =
  /^(?:prettier --check|eslint|astro check|tsc --noEmit|vitest run)(?: (?!-)\S+)*$/;
/** Elsewhere, a file could have the name of a known program. */
const SYSTEM_FOLDERS =
  /^(?:\/usr\/bin\/|\/bin\/|\/mingw64\/bin\/|(?:\/c|c:)[\\/](?:program files|windows)[\\/])(?!.*\.\.)/i;
const FOLDER_CHANGES = set('cd pushd popd set-location sl');
const DELETIONS = set('rm del erase ri rd rmdir remove-item');
const SHELLS = set('sh bash dash zsh ksh');
const POWERSHELLS = set('powershell pwsh');
const INTERPRETERS = set('node python python3 py perl ruby php lua osascript');

function programName(text: string): string {
  const name = text.split(/[\\/]/).at(-1) ?? '';
  return name
    .toLowerCase()
    .replace(/(?<=[^. ])[. ]+$/, '')
    .replace(/\.(?:exe|cmd|bat|com|ps1)$/, '');
}

/** Git and npm accept shortened long options, such as --forc. */
function isOption(argument: string, names: readonly string[]): boolean {
  const given = argument.replace(/=.*$/s, '').toLowerCase();
  return names.some(
    (name) =>
      given === name ||
      (name.startsWith('--') && given.length >= 4 && name.startsWith(given)),
  );
}

/** Letters of combined short options, up to the first one that takes a value. */
function shortOptions(argument: string, withValue = ''): string {
  if (!/^-[A-Za-z]/.test(argument)) return '';
  let letters = '';
  for (const letter of argument.slice(1)) {
    letters += letter;
    if (withValue.includes(letter)) break;
  }
  return letters;
}

const isDynamic = (word: Word) => word.dynamic;
const texts = (words: readonly Word[]) => words.map((word) => word.text);

const GIT_MESSAGES = set('-m --message -am');
const GITHUB_MESSAGES = set('-t --title -b --body');

/**
 * Removes texts written for people, for example a commit message. In other
 * subcommands, the same options have another meaning and take no text.
 */
function withoutMessages(program: string, words: Word[]): Word[] {
  const [first, second] = texts(
    words.filter(({ text }) => !text.startsWith('-')).slice(0, 2),
  );
  let options: ReadonlySet<string>;
  if (program === 'git' && /^(?:commit|tag)$/.test(first ?? '')) {
    options = GIT_MESSAGES;
  } else if (
    program === 'gh' &&
    /^(?:pr|issue) (?:create|edit|comment|review)$/.test(`${first} ${second}`)
  ) {
    options = GITHUB_MESSAGES;
  } else return words;
  return words.filter(({ text }, index) => {
    const previous = words[index - 1]?.text ?? '';
    if (options.has(previous)) return false;
    const [name = ''] = text.split('=', 1);
    return !(text.includes('=') && name.startsWith('--') && options.has(name));
  });
}

/** Another folder can have a package.json with the same script names. */
function startsInProjectRoot(context: Context): boolean {
  return (
    !context.moved &&
    withoutLinks(context.cwd) === withoutLinks(context.project)
  );
}

function requireKnown(words: readonly Word[], program: string): void {
  if (words.some(isDynamic)) {
    throw new GuardError(
      `${program} with a value that is only known when it runs is not supported`,
    );
  }
}

// ---- Git ----

const GIT_READ = set(
  'status diff log show rev-parse rev-list ls-files ls-tree ls-remote cat-file describe shortlog blame grep merge-base name-rev for-each-ref show-ref check-ignore check-attr count-objects diff-tree diff-index diff-files range-diff cherry version help add switch',
);
const GIT_ASK = set(
  'tag fetch pull merge cherry-pick revert apply restore checkout rm mv init clone archive update-index',
);
/** These options start other programs, write files or skip checks. */
const GIT_REFUSED_OPTIONS = [
  '--no-verify',
  '--output',
  '--ext-diff',
  '--textconv',
  '--exec',
  '--upload-pack',
  '--receive-pack',
  '--open-files-in-pager',
  '--config',
  '--template',
  '--git-dir',
  '--work-tree',
  '--force',
  '--discard-changes',
];

function judgePush(args: string[]): Decision {
  const flags = args.filter((arg) => arg.startsWith('-'));
  const allowed = set('-u --set-upstream -v --verbose --dry-run --porcelain');
  if (!flags.every((flag) => allowed.has(flag))) {
    return refuse(
      'this push uses an option that forces, deletes, skips checks or is unknown',
    );
  }
  const [remote, ...refs] = args.filter((arg) => !arg.startsWith('-'));
  if (remote !== 'origin' || refs.length !== 1) {
    return refuse('a push must name origin and exactly one branch');
  }
  const [ref = ''] = refs;
  const [from = '', target = from] = ref.split(':');
  const branch = target.replace(/^refs\/heads\//, '');
  const isClear =
    ref.split(':').length <= 2 &&
    [from, target].every((name) => /^\w[\w./-]*$/.test(name));
  if (!isClear) {
    return refuse('this push forces or deletes a branch, or is unclear');
  }
  if (/^(?:main|master|head|@)$/i.test(branch)) {
    return refuse('changes reach main only through a pull request');
  }
  return ask(`push to the branch ${JSON.stringify(branch)}`);
}

function judgeBranch(args: string[]): Decision {
  const letters = args.map((arg) => shortOptions(arg, 'u')).join('');
  const isForced = /[DMCf]/.test(letters);
  if (isForced || args.some((arg) => isOption(arg, ['--force']))) {
    return refuse('this forces a change of a branch');
  }
  const deletes = /[dm]/.test(letters);
  const long = ['--delete', '--move', '--edit-description'];
  return deletes || args.some((arg) => isOption(arg, long))
    ? ask('delete or rename a branch')
    : PASS;
}

function judgeCommit(args: string[]): Decision {
  const letters = args.map((arg) => shortOptions(arg, 'mFCctSu')).join('');
  if (letters.includes('n')) return refuse('checks must not be skipped');
  if (args.some((arg) => isOption(arg, ['--amend', '--author', '--date']))) {
    return refuse('this rewrites a commit or its author');
  }
  return ask('create a commit');
}

function judgeGit(words: Word[]): Decision {
  let index = 0;
  for (; words[index]?.text.startsWith('-'); index++) {
    const { text } = words[index] as Word;
    if (text === '-C') index++;
    else if (!/^(?:--no-pager|-P|--version|-v|--help|-h)$/.test(text)) {
      return refuse('this Git option can change settings or start programs');
    }
  }
  const name = words[index]?.text;
  if (name === undefined) return PASS;
  requireKnown(words.slice(0, index + 1), 'git');
  const rest = withoutMessages('git', words.slice(index)).slice(1);
  requireKnown(rest, 'git');
  const args = texts(rest);
  const [first = ''] = args;

  if (name === 'push') return judgePush(args);
  // rev-parse only prints folders, for example with --git-dir.
  if (
    name !== 'rev-parse' &&
    args.some((arg) => isOption(arg, GIT_REFUSED_OPTIONS))
  ) {
    return refuse(
      'this Git option forces, skips checks, writes files or starts programs',
    );
  }
  if (name === 'commit') return judgeCommit(args);
  if (name === 'branch') return judgeBranch(args);
  if (name === 'reset') {
    return args.some((arg) => isOption(arg, ['--hard', '--merge', '--keep']))
      ? refuse('this discards changes')
      : ask('move the current branch or the staged content');
  }
  if (name === 'stash') {
    if (first === 'list' || first === 'show') return PASS;
    return /^(?:|push|save|pop|apply|-.*)$/.test(first)
      ? ask('set changes aside or bring them back')
      : refuse('this deletes stored changes');
  }
  if (name === 'remote') {
    return /^(?:|-v|--verbose|show|get-url)$/.test(first)
      ? PASS
      : refuse('remote repositories are set by the owner');
  }
  if (
    name === 'worktree' &&
    args.some((arg) => /[fB]/.test(shortOptions(arg)))
  ) {
    return refuse('this can discard changes or move a branch');
  }
  if (name === 'worktree' || name === 'reflog') {
    if (first === 'list' || first === 'show' || first === '') return PASS;
    return name === 'worktree' &&
      /^(?:add|remove|move|lock|unlock)$/.test(first)
      ? ask('change a Git worktree')
      : refuse('this deletes recovery data');
  }
  if (name === 'tag') {
    if (first === '' || first === '-l' || first === '--list') return PASS;
    const letters = args.map((arg) => shortOptions(arg, 'umF')).join('');
    if (/[df]/.test(letters) || args.some((arg) => isOption(arg, ['--delete'])))
      return refuse('this deletes or moves a tag');
  }
  if (name === 'switch' && args.some((arg) => /[fC]/.test(shortOptions(arg)))) {
    return refuse('this can discard changes or move a branch');
  }
  if (name === 'add' && args.some((arg) => shortOptions(arg).includes('f'))) {
    return refuse('this adds a file that .gitignore excludes');
  }
  const letters = args.map((arg) => shortOptions(arg)).join('');
  if (name === 'checkout' && /[fB]/.test(letters)) {
    return refuse('this can discard changes or move a branch');
  }
  if (name === 'fetch' || name === 'pull') {
    const [remote = 'origin', ...refs] = args.filter((a) => !a.startsWith('-'));
    if (
      remote !== 'origin' ||
      refs.some((ref) => /[+:]/.test(ref)) ||
      /[fr]/.test(letters) ||
      args.some((arg) => isOption(arg, ['--rebase', '--refmap']))
    ) {
      return refuse('this uses another source, or it can rewrite a branch');
    }
  }
  if (name === 'grep' && args.some((arg) => arg.startsWith('-O'))) {
    return refuse('this Git option starts another program');
  }
  if (GIT_READ.has(name)) return PASS;
  if (GIT_ASK.has(name)) return ask(`git ${name} changes files or history`);
  return refuse('this Git command is unsafe or unknown');
}

// ---- GitHub CLI ----

const GH_READ =
  /^(?:pr (?:view|list|diff|checks|status)|run (?:view|list|watch)|issue (?:view|list|status)|repo view|release (?:view|list)|workflow (?:view|list)|cache list|label list|auth status|search \w+|event listen)$/;
const GH_ASK =
  /^(?:pr (?:create|edit|comment|ready|close|reopen|checkout|review)|issue (?:create|edit|comment|close|reopen)|run (?:rerun|cancel|download))$/;

function judgeGitHubApi(args: string[]): Decision {
  const withValue = set('--jq -q --cache');
  let endpoint: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? '';
    if (withValue.has(arg)) index++;
    else if (/^(?:--paginate|--slurp|--include|-i|--jq=.*)$/s.test(arg))
      continue;
    else if (arg.startsWith('-') || endpoint !== undefined) {
      return refuse('gh api is allowed only for simple read requests');
    } else endpoint = arg;
  }
  return endpoint === undefined || /graphql/i.test(endpoint)
    ? refuse('gh api is allowed only for simple read requests')
    : ask('read data through the GitHub API');
}

function judgeGitHub(words: Word[]): Decision {
  const rest = withoutMessages('gh', words);
  requireKnown(rest, 'gh');
  const args = texts(rest);
  if (/^(?:-R|--repo)$/.test(args[0] ?? '')) args.splice(0, 2);
  if (args[0] === '--version') return PASS;
  if (args[0] === 'api') return judgeGitHubApi(args.slice(1));
  const name = args.slice(0, 2).join(' ');
  if (
    args.some((arg) => /^(?:--show-token|--approve|--admin|--auto)/.test(arg))
  )
    return refuse('this shows a token or replaces an approval by the owner');
  const letters = args.map((arg) => shortOptions(arg)).join('');
  if (name === 'auth status' && letters.includes('t')) {
    return refuse('this shows a token');
  }
  if (name === 'pr review' && letters.includes('a')) {
    return refuse('only the owner approves a pull request');
  }
  if (GH_READ.test(name)) return PASS;
  if (GH_ASK.test(name)) return ask(`gh ${name}`);
  return refuse('merging and changes of GitHub belong to the owner');
}

// ---- npm ----

const NPM_OPTIONS =
  /^(?:-s|--silent|-D|--save-dev|-E|--save-exact|--json|--long|--all|-a|--dry-run|--package-lock-only|--ignore-scripts|--no-audit|--no-fund|--omit=dev|--depth=\d+|--audit-level=\w+|--loglevel=\w+|-v|--version|-h|--help)$/;
const NPM_READ = set(
  'ls list ll view info show outdated explain why help query root prefix bin ping doctor search fund',
);
const NPM_ASK = set(
  'ci clean-install install i add update up upgrade uninstall remove rm r un dedupe prune audit pack',
);
/** ADR-0003: exact versions from the npm registry. */
const PACKAGE =
  /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@\d+\.\d+\.\d+(?:-[\w.]+)?$/;

function judgeScript(args: string[], context: Context): Decision {
  const [script, ...rest] = args;
  if (script === undefined) return PASS;
  const areTests =
    script === 'test:unit' &&
    rest.every((arg) => /^tests\/[\w./-]+$/.test(arg) && !arg.includes('..'));
  return REVIEWED_SCRIPTS.has(script) &&
    (rest.length === 0 || areTests) &&
    startsInProjectRoot(context)
    ? PASS
    : ask('run a script, folder or option that is not a reviewed check');
}

function judgeNpm(words: Word[], context: Context): Decision {
  requireKnown(words, 'npm');
  const all = texts(words);
  const end = all.indexOf('--');
  const own = end < 0 ? all : all.slice(0, end);
  if (own.some((arg) => arg.startsWith('-') && !NPM_OPTIONS.test(arg))) {
    return refuse(
      'this npm option is unknown, forces a result or weakens a protection',
    );
  }
  if (all.some((arg) => /[&|<>^%"`\n]/.test(arg))) {
    return refuse('npm arguments with special characters are not supported');
  }
  const [name, ...rest] = own.filter((arg) => !arg.startsWith('-'));
  if (name === 'run' || name === 'run-script') {
    return judgeScript(
      end < 0 ? rest : [...rest, ...all.slice(end + 1)],
      context,
    );
  }
  if (name === 'test' || name === 't') return judgeScript(['test'], context);
  if (name === undefined || NPM_READ.has(name)) return PASS;
  if (name === 'config' && rest[0] === 'get' && rest.length === 2) return PASS;
  if (name === 'audit' && rest.length === 0) return PASS;
  if (!NPM_ASK.has(name)) {
    return refuse('this npm command publishes, changes settings or is unknown');
  }
  const adds = /^(?:install|i|add|update|up|upgrade)$/.test(name);
  if (adds && !rest.every((spec) => PACKAGE.test(spec))) {
    return refuse('a package needs its registry name and an exact version');
  }
  return ask(`npm ${name} can change installed packages or the lockfile`);
}

function judgeNpx(words: Word[], context: Context): Decision {
  requireKnown(words, 'npx');
  const args = texts(words);
  while (/^(?:--no|--no-install)$/.test(args[0] ?? '')) args.shift();
  const [name = '', ...rest] = args;
  const isInstalled =
    /^[a-z0-9][\w.-]*$/i.test(name) &&
    existsSync(join(context.project, 'node_modules', '.bin', name));
  if (!isInstalled) {
    return refuse('npx may start only programs of installed packages');
  }
  if (rest.some((arg) => /[&|<>^%"`\n]/.test(arg))) {
    return refuse('npx arguments with special characters are not supported');
  }
  // `astro add` installs packages without the checks of ADR-0003.
  if (
    name === 'astro' &&
    !/^(?:dev|build|preview|check|sync|info|--version|--help)$/.test(
      rest[0] ?? '',
    )
  ) {
    return refuse('this Astro command changes the project');
  }
  const isReviewed =
    REVIEWED_NPX.test(args.join(' ')) && startsInProjectRoot(context);
  const own = words.slice(words.length - rest.length);
  return strictest([
    judgeWords(name, own, context, isReviewed),
    isReviewed
      ? PASS
      : ask(`run ${name} in a form that is not a reviewed check`),
  ]);
}

// ---- Other programs ----

function judgeInterpreter(
  program: string,
  words: Word[],
  context: Context,
): Decision {
  let [first, second] = words;
  if (program === 'node' && first?.text === '--env-file=tooling.env') {
    [first, second] = [second, undefined];
  }
  if (program === 'node' && first?.text === '--check' && second) return PASS;
  if (first && /^(?:--version|-V|-v)$/.test(first.text)) return PASS;
  if (!first || first.dynamic || /^-|^[a-z]{2,}:|^inspect$/i.test(first.text)) {
    return refuse('code inside a command cannot be checked; use a script file');
  }
  const isReviewed =
    program === 'node' &&
    words.length === 1 &&
    REVIEWED_PROGRAMS.has(first.text) &&
    startsInProjectRoot(context) &&
    withoutLinks(context.project, first.text) !== undefined;
  return isReviewed ? PASS : ask(`run an unreviewed program with ${program}`);
}

function judgeDeletion(args: string[], dialect: Dialect): Decision {
  // PowerShell accepts shortened names: -r, -rec, -Recurse.
  const recursive =
    dialect === 'powershell' ? /^-r|^\/s$/i : /^-[a-z]*r|^--r|^\/s$/i;
  const isRecursive = args.some((arg) => recursive.test(arg));
  return isRecursive
    ? refuse('recursive deletion is not allowed')
    : ask('delete files');
}

function judgeNestedShell(
  program: string,
  words: Word[],
  context: Context,
  depth: number,
): Decision {
  requireKnown(words, program);
  if (depth >= MAX_NESTED_SHELLS) return refuse('too many nested shells');
  const args = texts(words);
  let dialect: Dialect = 'bash';
  let script: string | undefined;
  if (SHELLS.has(program)) {
    if (/^-[elx]*c$/.test(args[0] ?? '') && args.length === 2) script = args[1];
  } else {
    dialect = 'powershell';
    while (/^-(?:noprofile|nologo|noninteractive)$/i.test(args[0] ?? '')) {
      args.shift();
    }
    // PowerShell joins the remaining words and reads them as code again.
    if (/^-(?:c|command)$/i.test(args[0] ?? '') && args.length === 2) {
      script = args[1];
    }
  }
  if (script !== undefined) {
    return judgeCommands(
      parseShell(script, dialect),
      { ...context, dialect },
      depth + 1,
    );
  }
  return /^[\w./\\-]+\.(?:sh|ps1)$/.test(args[0] ?? '') &&
    !args[0]?.startsWith('-')
    ? ask('run a shell script, whose content is not checked')
    : refuse('this shell call cannot be checked');
}

/** Parts of a word that can be a path, for example after "=" or ":". */
function pathsIn(text: string): string[] {
  const parts = text.split(/[=,]|(?<!^[A-Za-z]):/);
  // A short option can contain its file: grep -fnames.txt
  const attached = /^-[a-z]*f(.+)$/i.exec(text)?.[1] ?? '';
  return [
    text,
    ...parts,
    ...parts.map((part) => part.replace(/^@/, '')),
    attached,
  ].filter((path) => path !== '');
}

/** PowerShell programs expand wildcards themselves, also in quotes. */
const isPattern = (word: Word, dialect: Dialect) =>
  dialect === 'powershell' ? hasWildcard(word.text) : word.glob;

function mentionsSecret(word: Word, dialect: Dialect): boolean {
  // PowerShell shows environment variables like files.
  if (/^(?:env|variable):/i.test(word.text)) return true;
  return pathsIn(word.text).some(
    (path) =>
      isSecret(path) ||
      (isPattern(word, dialect) && patternMatchesSecret(path)),
  );
}

function relativeToProject(path: string, project: string): string {
  const normal = (value: string) =>
    value
      .replaceAll('\\', '/')
      .replace(/^\/([a-z])(?=\/|$)/i, '$1:')
      .toLowerCase();
  const root = `${normal(project).replace(/\/$/, '')}/`;
  const text = posix.normalize(normal(path));
  return text.startsWith(root) ? text.slice(root.length) : text;
}

/**
 * Turns /c/folder and /tmp of Git Bash into Windows paths. PowerShell accepts
 * a backslash on every system.
 */
function toLocalPath(path: string, dialect: Dialect): string {
  if (dialect === 'powershell') return path.replaceAll('\\', '/');
  if (process.platform !== 'win32') return path;
  return path
    .replace(/^\/([a-z])(?=\/|$)/i, '$1:/')
    .replace(/^\/tmp(?=\/|$)/, () => tmpdir());
}

/** Another command could have changed the folder of a relative path. */
const judgeFolder = ({ moved }: Context) =>
  moved ? ask('use files after changing the folder') : PASS;

function judgeFile(path: string, access: Access, context: Context): Decision {
  if (path === '/dev/null') return PASS;
  return judgePath(toLocalPath(path, context.dialect), access, context);
}

const OUTSIDE = /^(?:[\\/~]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i;

/** Git, gh and npm: a branch or package name is not a file. */
function judgeExistingFiles(words: Word[], context: Context): Decision {
  return strictest(
    words
      .flatMap((word) => pathsIn(word.text))
      .map((path) => toLocalPath(path, context.dialect))
      .filter(
        (path) => OUTSIDE.test(path) || existsSync(resolve(context.cwd, path)),
      )
      .map((path) => judgePath(path, 'read', context)),
  );
}

/** Judges each word that can be a file, and what is behind a link. */
function judgeFiles(
  words: Word[],
  access: Access,
  context: Context,
  isProgramKnown: boolean,
): Decision {
  return strictest(
    words.flatMap((word) => {
      const [text = '', ...parts] = pathsIn(word.text);
      const isOption = text.startsWith('-');
      if (isOption && /^--?[\w-]*$/.test(text) && parts.length <= 2) return [];
      const decisions = [...new Set(isOption ? parts : [text, ...parts])]
        .filter((path) => isProgramKnown || !/^..+:/.test(path))
        .map((path) =>
          isPattern(word, context.dialect) && hasWildcard(path)
            ? judgeWildcard(
                toLocalPath(path, context.dialect),
                access,
                context,
                context.dialect === 'powershell',
              )
            : judgeFile(path, access, context),
        );
      return [...decisions, judgeFolder(context)];
    }),
  );
}

/** Position of the text to search for, which is not a file name. */
function findSearchText(program: string, words: Word[]): number {
  if (/^(?:[ef]?grep|rg)$/.test(program)) {
    // These options move the text to another place.
    const other = /^-[a-zA-Z]*[ef]|^--(?:f|reg)/;
    return words.some(({ text }) => other.test(text))
      ? -1
      : words.findIndex(({ text }) => !text.startsWith('-'));
  }
  if (program !== 'select-string' && program !== 'sls') return -1;
  const option = words.findIndex(({ text }) => /^-pattern$/i.test(text));
  if (option >= 0) return option + 1;
  return words[0]?.text.startsWith('-') ? -1 : 0;
}

/** Searches that choose files themselves, for example hidden files or links. */
function searchesEverything(program: string, args: string[]): boolean {
  const letters = args.map((arg) => shortOptions(arg)).join('');
  const has = (name: RegExp) => args.some((arg) => name.test(arg));
  if (has(/^--files0/)) return true;
  if (program === 'rg') {
    return (
      /[uL]/.test(letters) || has(/^-[a-zA-Z]*\.|^--(?:hid|no-ig|unr|fol)/)
    );
  }
  return (
    /^[ef]?grep$/.test(program) &&
    (/[rRd]/.test(letters) || has(/^--(?:de|di|rec)/))
  );
}

function judgeWords(
  program: string,
  words: Word[],
  context: Context,
  onlyReads = false,
): Decision {
  const search = findSearchText(program, words);
  const candidates = words.filter((_, index) => index !== search);
  if (candidates.some((word) => mentionsSecret(word, context.dialect))) {
    return refuse('this names a secret file');
  }
  if (NAMES_ONLY.has(program)) return PASS;
  const known = isKnown(program, texts(words));
  if (
    onlyReads ||
    READERS.has(program) ||
    INTERPRETERS.has(program) ||
    (program === 'sed' && known)
  ) {
    return judgeFiles(candidates, 'read', context, true);
  }

  const paths = candidates.flatMap((word) => pathsIn(word.text));
  if (paths.some((path) => /(?:^|[\\/])\.git(?:[\\/]|$)/i.test(path))) {
    return refuse('files inside .git are changed only by Git');
  }
  if (paths.some((path) => /[\\/]?\.claude[\\/]settings\./i.test(path))) {
    return refuse('Claude Code settings are not changed by commands');
  }
  const isRule = paths.some((path) =>
    isProtected(relativeToProject(path, context.project)),
  );
  return strictest([
    judgeFiles(candidates, 'write', context, known),
    isRule
      ? ask('this can change a file with rules, checks, packages or indexing')
      : PASS,
  ]);
}

/** Other programs could start commands or change files in unknown ways. */
function isKnown(program: string, args: string[]): boolean {
  if (program === 'sed') {
    // Only prints lines. Other sed scripts can write files.
    return /^-n \d+(?:,\d+)?p(?: [^-]\S*)?$/.test(args.join(' '));
  }
  return (
    /^(?:git|gh|npm|set)$/.test(program) ||
    [READERS, WRITERS, DELETIONS, INTERPRETERS].some((names) =>
      names.has(program),
    )
  );
}

function judgeProgram(
  program: string,
  words: Word[],
  context: Context,
  depth: number,
): Decision {
  if (NETWORK.has(program))
    return refuse('direct network access is not allowed');
  if (DEPLOYMENT.has(program)) return refuse('deployment belongs to the owner');
  if (INSTALLERS.has(program)) {
    return refuse('only npm is used, and it needs approval');
  }
  if (SYSTEM.has(program)) {
    return refuse(`${program} changes the system or hides what will run`);
  }
  if (PRINTERS.has(program)) {
    return words[0]?.text.startsWith('-v')
      ? refuse('this sets a variable')
      : PASS;
  }
  if (SHELLS.has(program) || POWERSHELLS.has(program)) {
    return judgeNestedShell(program, words, context, depth);
  }
  if (program === 'npx') return judgeNpx(words, context);

  const args = texts(words);
  const decisions: Decision[] = [];
  if (program === 'git') {
    decisions.push(judgeGit(words));
    // These options read files that do not belong to the repository.
    if (args.some((arg) => isOption(arg, ['--no-index', '--contents']))) {
      decisions.push(ask('read files outside the repository'));
    }
  } else if (program === 'gh') decisions.push(judgeGitHub(words));
  else if (program === 'npm') decisions.push(judgeNpm(words, context));
  else requireKnown(words, program);

  if (DELETIONS.has(program))
    decisions.push(judgeDeletion(args, context.dialect));
  if (
    program === 'find' &&
    args.some((arg) => /^-(?:delete|exec|ok|fprint|fls)/.test(arg))
  ) {
    decisions.push(refuse('find may only list files'));
  }
  if (program === 'rg' && args.some((arg) => /^--(?:pre|hostname-b)/.test(arg)))
    decisions.push(refuse('this option starts another program'));
  if (
    /^(?:set)$/.test(program) &&
    !/^(?:-[eux]+|-e?u?o pipefail)$/.test(args.join(' '))
  )
    decisions.push(refuse('this changes the shell'));
  if (FOLDER_CHANGES.has(program) && args.every((arg) => arg.startsWith('-'))) {
    decisions.push(ask('this goes to the home folder or an earlier folder'));
  }
  if (searchesEverything(program, args)) {
    decisions.push(
      ask('this search can open secret files; the Grep tool leaves them out'),
    );
  }
  if (
    /^(?:new-item|ni)$/.test(program) &&
    args.some((arg) => /link|junction/i.test(arg))
  ) {
    decisions.push(ask('create a link'));
  }
  if (!isKnown(program, args)) {
    decisions.push(ask(`run the program ${JSON.stringify(program)}`));
  }
  const plain =
    program === 'git' || program === 'gh'
      ? withoutMessages(program, words)
      : words;
  if (program === 'git' || program === 'gh' || program === 'npm') {
    if (plain.some((word) => mentionsSecret(word, context.dialect))) {
      return refuse('this names a secret file');
    }
    if (program === 'gh' && plain.some((word) => word.glob)) {
      return refuse('gh needs exact file names');
    }
    decisions.push(judgeExistingFiles(plain, context));
  } else decisions.push(judgeWords(program, plain, context));
  return strictest(decisions);
}

/** Programs that start the command after them. */
function unwrap(command: Command): Command {
  let { words } = command;
  const assignments = [...command.assignments];
  for (;;) {
    const name = programName(words[0]?.text ?? '');
    if (name === 'command' && /^-[vV]$/.test(words[1]?.text ?? '')) break;
    if (/^(?:command|nohup|time|env)$/.test(name)) {
      words = words.slice(1);
      while (name === 'env' && /^\w+=/.test(words[0]?.text ?? '')) {
        assignments.push(words[0]?.text.split('=')[0] ?? '');
        words = words.slice(1);
      }
    } else if (name === 'timeout') {
      if (!/^[\d.]+[smh]?$/.test(words[1]?.text ?? '')) {
        throw new GuardError('timeout with options is not supported');
      }
      words = words.slice(2);
    } else break;
    if (words[0]?.text.startsWith('-')) {
      throw new GuardError(`${name} with options is not supported`);
    }
  }
  return { ...command, words, assignments };
}

function judgeCommand(
  command: Command,
  context: Context,
  depth: number,
): Decision {
  const { words, assignments, reads, writes, hasInput } = unwrap(command);
  if (assignments.some((name) => RISKY_VARIABLES.test(name))) {
    return refuse('this variable can change what runs');
  }
  requireKnown([...reads, ...writes], 'a redirection');
  if ([...reads, ...writes].some((word) => word.glob)) {
    return refuse('a redirection needs one exact file name');
  }
  if (reads.some((word) => mentionsSecret(word, context.dialect))) {
    return refuse('this names a secret file');
  }
  const decisions = [
    ...reads.map(({ text }) => judgeFile(text, 'read', context)),
    ...writes.map(({ text }) => judgeFile(text, 'write', context)),
    reads.length + writes.length > 0 ? judgeFolder(context) : PASS,
  ];

  const [first, ...args] = words;
  if (!first) {
    return command.words.length > 0
      ? refuse('this shows environment variables')
      : strictest(decisions);
  }
  if (
    first.dynamic ||
    (first.glob && first.text !== '[') ||
    first.text.trim() === ''
  ) {
    return refuse('the program name is only known when the command runs');
  }
  const program = programName(first.text);
  if (/[\\/]/.test(first.text) && !SYSTEM_FOLDERS.test(first.text)) {
    decisions.push(ask('run a program from a folder'));
  }
  const isShell = SHELLS.has(program) || POWERSHELLS.has(program);
  if (isShell && context.moved) {
    return refuse('a nested shell after changing the folder is not supported');
  }
  if (hasInput && (isShell || INTERPRETERS.has(program))) {
    return refuse(`${program} would run code that cannot be checked`);
  }
  if (
    context.dialect === 'powershell' &&
    !PRINTERS.has(program) &&
    !program.includes('-') &&
    args.some((word) => word.text.includes('"'))
  ) {
    // Windows PowerShell passes such arguments to programs incorrectly.
    return refuse(
      'double quotes inside a PowerShell argument are not reliable',
    );
  }
  if (INTERPRETERS.has(program)) {
    decisions.push(judgeInterpreter(program, args, context));
  }
  decisions.push(judgeProgram(program, args, context, depth));
  return strictest(decisions);
}

export function judgeCommands(
  commands: readonly Command[],
  context: Context,
  depth = 0,
): Decision {
  const programs = commands.map((command) =>
    programName(unwrap(command).words[0]?.text ?? ''),
  );
  const changes = programs.filter((name) => FOLDER_CHANGES.has(name)).length;
  if (changes > 0 && programs.includes('npx')) {
    return refuse('npx must start in the project folder');
  }
  const source = programs.findIndex((name) => FILE_SOURCES.has(name));
  const passesFiles =
    context.dialect === 'powershell' &&
    source >= 0 &&
    commands.some(
      ({ hasInput }, index) =>
        hasInput && index > source && !NAMES_ONLY.has(programs[index] ?? ''),
    );
  return strictest([
    passesFiles ? ask('a pipe chooses the files of this command') : PASS,
    ...commands.map((command, index) => {
      // The target of a single change is still relative to the known folder.
      const isOnlyChange =
        changes === 1 && FOLDER_CHANGES.has(programs[index] ?? '');
      const moved = changes > 0 && !isOnlyChange;
      return judgeCommand(command, { ...context, moved }, depth);
    }),
  ]);
}
