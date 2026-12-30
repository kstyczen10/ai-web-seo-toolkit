import { describe, expect, it } from 'vitest';
import type { Decision, ToolCall } from '../../tools/agent-guards/hook.ts';
import { GuardError } from '../../tools/agent-guards/hook.ts';
import { judgeShellTool } from '../../tools/agent-guards/shell-tools.ts';
import { fileURLToPath } from 'node:url';

// The commands below are only text. No test runs one of them.
const project = fileURLToPath(new URL('../../', import.meta.url));

function judge(
  tool: string,
  command: string,
  extra: Partial<ToolCall> = {},
): Decision['action'] {
  const call: ToolCall = {
    tool,
    input: { command },
    cwd: project,
    project,
    agent: undefined,
    serverSource: undefined,
    ...extra,
  };
  try {
    return judgeShellTool(call).action;
  } catch (error) {
    // The hook turns every error into a refusal. Others are defects here.
    if (error instanceof GuardError) return 'refuse';
    throw error;
  }
}

/** One command per line. */
const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('//'));

const BOTH_REFUSE = lines(String.raw`
  // Git: force, delete, rewrite, skip checks
  git push --force origin feat/x
  git push --forc origin feat/x
  git push -f origin feat/x
  git push -uf origin feat/x
  git push --force-with-lease origin feat/x
  git push --mirror origin
  git push --all origin
  git push --delete origin feat/x
  git push -d origin feat/x
  git push origin :feat/x
  git push origin +feat/x
  git push --no-verify origin feat/x
  git push origin main
  git push origin HEAD:main
  git push origin feat/x:refs/heads/main
  git push origin MAIN
  git push origin HEAD
  git push
  git push origin
  git push https://example.com/x.git feat/x
  git push origin feat/x feat/y
  git -C . push -f origin feat/x
  git -c core.hooksPath=none commit -m x
  git --git-dir=other/.git status
  git --exec-path=. status
  git commit --no-verify -m x
  git commit --no-ver -m x
  git commit -n -m x
  git commit -anm x
  git commit --amend -m x
  git commit --author=x -m x
  git reset --hard
  git reset --har HEAD~1
  git reset --keep HEAD~1
  git clean -fd
  git filter-branch --tree-filter x
  git filter-repo --path x
  git rebase main
  git replace a b
  git update-ref refs/heads/main abc
  git reflog expire --all
  git branch -D feat/x
  git branch -d -f feat/x
  git branch --delete --force feat/x
  git branch -M new
  git branch -C old new
  git branch -f main HEAD
  git switch -C main
  git switch --discard-changes main
  git switch -f main
  git config core.hooksPath x
  git config --get user.email
  git remote set-url origin https://example.com
  git remote add x https://example.com
  git stash drop
  git stash clear
  git tag -d v1
  git tag -f v1
  git worktree prune
  git unknown-alias
  git submodule foreach ls
  git bisect run x
  git fetch origin +main:main
  git fetch origin x:main
  git fetch https://example.com/x main
  git pull https://example.com/x main
  git pull --rebase
  git checkout -f
  git checkout -B main
  git worktree remove -f x
  git gc --prune=now
  git push origin "x:refs/heads/main "
  git push origin x:y:main
  git diff --output=AGENTS.md
  git log -m --output=x
  git diff --ext-diff
  git grep --open-files-in-pager=sh x
  git grep -Osh x
  git ls-remote --upload-pack=x origin
  git show HEAD:.env
  git diff -b .env
  git add .env
  git add -f dist
  // GitHub
  gh pr merge 5
  gh pr merge --help
  gh -R a/b pr merge 5 --squash
  gh pr review 5 --approve
  gh pr review 5 -a
  gh api -X PUT repos/a/b/pulls/5/merge
  gh api -XDELETE repos/a/b
  gh api --method=PATCH repos/a/b
  gh api repos/a/b -f name=x
  gh api repos/a/b --input body.json
  gh api graphql
  gh repo edit --visibility private
  gh repo delete a/b
  gh secret set X
  gh release create v1
  gh workflow run ci.yml
  gh auth token
  gh auth status --show-token
  gh auth status -t
  gh alias set x y
  gh extension install a/b
  // npm
  npm publish
  npm publish --dry-run
  npm config set ignore-scripts false
  npm config list
  npm install --force
  npm install --forc
  npm install -f
  npm install --legacy-peer-deps
  npm install --ignore-scripts=false
  npm install --no-ignore-scripts
  npm install --min-release-age=0
  npm install --registry=https://example.com
  npm install -g typescript
  npm install left-pad
  npm install left-pad@latest
  npm install left-pad@^1.0.0
  npm install https://example.com/x.tgz
  npm install github:a/b
  npm install ./folder
  npm install x@npm:y@1.0.0
  npm --prefix=other install
  npm exec cowsay
  npm x cowsay
  npm init astro
  npm version patch
  npm login
  npm token list
  npm link
  npm rebuild
  npm unknown
  npx cowsay
  npx -y cowsay
  npx prettier@3.0.0 --check .
  npx wrangler deploy
  npx astro add react
  nice npm publish
  busybox sh
  node inspect x.js
  node https://example.com/x.js
  cat .env~
  cat .envrc
  cat /proc/self/environ
  grep -f .env x
  grep -e x .env
  // Deployment, installers, network, system
  wrangler pages deploy dist
  netlify deploy --prod
  vercel --prod
  gh-pages -d dist
  docker run x
  yarn add x
  pnpm install
  bunx x
  pip install x
  winget install x
  curl https://example.com
  curl example.com
  curl.exe https://example.com
  /usr/bin/curl https://example.com
  wget https://example.com
  ssh host
  scp a host:b
  sudo ls
  claude --settings none.json
  cmd /c del x
  cmd //c del x
  reg add HKCU\x
  schtasks /create
  eval ls
  node -e 1
  node --eval 1
  node -p 1
  node -r ./x.js y.js
  node --import ./x.js y.js
  node --env-file=tooling.env -e 1
  node --env-file=.env x.ts
  node
  node -
  python -c 1
  python -
  // Secrets
  cat .env
  cat ./.env.local
  cat docs/../.env
  cat .ENV
  cat certs/server.pem
  cat secrets/token.txt
  cat ~/.ssh/config
  cat ~/.npmrc
  cat ~/.netrc
  cat .env*
  cat .e*
  cat *.pem
  cat .*
  cat "My Docs/.env"
  cp .env copy.txt
  grep x .env
  grep -r x --include=.env .
  node x.ts --env-file=.env
  // Nested or hidden
  powershell -EncodedCommand ZQBjAGgAbwA=
  powershell -enc ZQBjAGgAbwA=
  powershell -Command "git push --force origin x"
  pwsh -c "Invoke-WebRequest https://example.com"
  powershell -File .\x.exe
  bash -c "git push --force origin x"
  bash -c "bash -c 'npm publish'"
  bash -s
  sh
  cd other && npx prettier --check .
  cd other && command npx prettier --check .
  command cd other && npx prettier --check .
  git status && git push --force origin x
  git status; npm publish
  git status | sh
`);

const BASH_REFUSE = [
  ...lines(String.raw`
  g\it push --force origin x
  g'i't push --force origin x
  "git" push "--force" origin x
  git push "-f" origin x
  "/c/Program Files/Git/bin/git.exe" push --force origin x
  (git push --force origin x)
  echo $(git push --force origin x)
  echo "$(npm publish)"
  echo ${'`'}npm publish${'`'}
  cat <(npm publish)
  $X push
  gi$X push
  '' push
  git $X
  git push origin $X
  git commit $X
  rm $X
  cat $FILE
  $(echo git) push
  git{,} push
  {git,push}
  g?t push
  if true; then npm publish; fi
  for x in 1; do npm publish; done
  while true; do ls; done
  { npm publish; }
  ! npm publish
  f() { npm publish; }
  function f { npm publish; }
  case x in x) ls;; esac
  [[ -f x ]]
  ((1))
  echo $((1))
  echo ${'$'}{X:-$(npm publish)}
  $'git' push
  echo $'\x41'
  a=(1 2)
  PATH=. ls
  GIT_DIR=x git status
  NODE_OPTIONS=--import=x node y.js
  npm_config_ignore_scripts=false npm ci
  LD_PRELOAD=x ls
  export PATH=.
  env PATH=. ls
  env
  env -i git status
  printenv
  printf -v PATH x
  env FOO=1 git push --force origin x
  FOO=1 npm publish
  timeout 5 npm publish
  timeout -k 5 5 npm publish
  nohup npm publish
  command npm publish
  time npm publish
  exec npm publish
  builtin cd x
  source x.sh
  . x.sh
  alias git=x
  set -a
  ls | xargs rm
  find . -delete
  find . -exec rm x ;
  find . -name x -execdir ls +
  rg --pre=sh x
  rm -r x
  rm -rf x
  rm -fr x
  rm -R x
  rm --recursive x
  rm --rec x
  echo $GITHUB_TOKEN
  echo "$API_KEY"
  cat < .env
  cat x > .git/config
  echo x >> .git/hooks/pre-commit
  cp x .git/hooks/pre-commit
  echo x > .claude/settings.local.json
  cp x .claude/settings.json
  echo x > ~/.claude/settings.json
  echo x > $FILE
  echo x > a*
  echo x > //server/share/x
  echo "git push" | bash
  cat x.js | node
  cd x && bash y.sh
  echo 'unclosed
  echo "unclosed
  ls &&
  | ls
  ls )
  ( ls
`),
  'ls \\',
  'ls\nnpm publish',
  'ls # comment\nnpm publish',
  'echo a#b\nnpm publish',
  "echo '#'\nnpm publish",
  'echo "<<A"\nnpm publish\nA',
  'echo x # <<A\nnpm publish\nA',
  "cat <<<'A'\nnpm publish",
  "cat <<'A'\ntext\nA\nnpm publish",
  "bash <<'A'\nls\nA",
  "node <<'A'\n1\nA",
  'cat <<A\n$(npm publish)\nA',
  'cat <<A\n`npm publish`\nA',
  "cat <<'A'\nno end",
  'cat <<\'A\' "x\n" \nA',
  'ls\rnpm publish',
  'ls\u0000',
  'ls \u202e',
  'git\u00a0status',
  `echo ${'$(echo '.repeat(6)}x${')'.repeat(6)}`,
  'git commit -m "$(npm publish)"',
  'git push\\\n --force origin x',
];

const POWERSHELL_REFUSE = [
  ...lines(String.raw`
  Remove-Item x -Recurse
  Remove-Item x -rec -Force
  rm -r x
  rd /s x
  R${'`'}emove-Item x
  & git push --force origin x
  & 'C:\Program Files\Git\cmd\git.exe' push --force origin x
  & $x
  $x = 1
  Write-Output $x
  Write-Output "$x"
  Write-Output "$(npm publish)"
  Write-Output $env:PATH
  Get-ChildItem env:
  gci Env:PATH
  (npm publish)
  Get-ChildItem | ForEach-Object { npm publish }
  if (1) { npm publish }
  [System.IO.File]::Delete('x')
  @(npm publish)
  Invoke-Expression 'ls'
  iex ls
  Invoke-Command x
  Start-Process git
  Invoke-WebRequest https://example.com
  iwr https://example.com
  irm https://example.com
  Import-Module x
  Set-Alias g git
  Set-ExecutionPolicy Bypass
  git --% push --force origin x
  git commit -m 'a" --no-verify "b'
  npm ci ; npm publish
  npm ci && npm publish
  Get-Content .env
  Get-Content -Path:.env
  Get-Content a,.env
  Select-String -Path .env -Pattern x
  Select-String x .env
  Get-Content C:\Users\me\.ssh\id_rsa
  Get-Content 'C:\Users\me\My Files\.env'
  Get-Content x > .git\config
  Write-Output x > .claude\settings.local.json
  Set-Content .git\config x
  <# x #> npm publish
  Write-Output 'unclosed
  ls ||
  Get-Content x &
  npm run x –-force
`),
  'Write-Output x\r\nnpm publish',
  'git commit -m ‘x’',
  "git commit -m @'\ntext",
  'git commit -m @"\n$(npm publish)\n"@',
  "git commit -m @'\ntext\n'@ --no-verify",
];

const BOTH_ASK = lines(String.raw`
  git commit -m "docs: x"
  git commit -am "docs: x"
  git -C . commit -m x
  git push origin feat/x
  git push -u origin feat/x
  git push --dry-run origin feat/x
  git push origin HEAD:feat/x
  git tag v1.0.0
  git merge --ff-only origin/main
  git pull
  git fetch origin
  git restore README.md
  git checkout main
  git reset --soft HEAD~1
  git branch -d feat/x
  git branch -m a b
  git rm README.md
  git stash
  git worktree add ../x
  gh pr create --title "x" --body "y"
  gh pr edit 5 --body-file x.md
  gh pr comment 5 --body "x"
  gh api repos/a/b/branches/main/protection
  gh api repos/a/b --jq .name
  gh run rerun 5
  npm ci
  npm install
  npm install --save-dev --save-exact left-pad@1.3.0
  npm uninstall left-pad
  npm audit fix
  rm x.txt
  cp x .github/workflows/ci.yml
  mv package.json old.json
  cp x docs/../AGENTS.md
  cp x ./src/config/indexing.ts
  npx prettier --write AGENTS.md
  cd docs && cp a b
  chmod +x x.sh
  bash x.sh
  git status && npm ci
  python x.py
  unknown-program x
  make
  tar czf x.tgz .
  ./x.sh
  ./git status
  tools/cat x
  cp -r . ../copy
  mv x ~/x
  grep -r x .
  grep -rn x
  rg --hidden x
  rg -uu x
  npm test
  node x.js
  node --env-file=tooling.env x.ts
`);

const BASH_ASK = [
  ...lines(String.raw`
  echo x > AGENTS.md
  echo x >> package.json
  echo x &> .github/x
  echo x 2> security/x
  sed -i s/a/b/ .npmrc
  sed -ni p AGENTS.md
  sed -n 'w x' AGENTS.md
  sed s/a/b/e x
  awk 1 x
  uniq x AGENTS.md
  npm install @astrojs/check@0.9.4
  echo x | tee AGENTS.md
  echo x > ../outside.txt
  cd docs && echo x > y
  ln -s a b
  bash -c "git commit -m x"
  grep -rn ".env" docs
`),
  `git commit -m "$(cat <<'EOF'\nfix: x\n\nnpm publish, .env and \`code\`\nEOF\n)"`,
  "git commit -F - <<'EOF'\nfix: x\nEOF",
];

const POWERSHELL_ASK = [
  ...lines(String.raw`
  Remove-Item x.txt
  Remove-Item x.txt -Force
  del x.txt
  Set-Content AGENTS.md x
  npm install '@astrojs/check@0.9.4'
  Set-Content -Path:AGENTS.md x
  Write-Output x > .\package.json
  Copy-Item x .github\workflows\ci.yml
  New-Item -ItemType SymbolicLink x
  powershell -NoProfile -Command "git commit -m x"
`),
  "git commit -m @'\nfix: x\n\nIt's $(npm publish) and .env\n'@",
];

const BOTH_PASS = lines(String.raw`
  git status --short
  git diff --stat
  git diff --cached --name-only
  git log --oneline -5 --grep=force
  git show HEAD
  git rev-parse --git-dir
  git --no-pager log -1
  git branch
  git branch --show-current
  git branch -vv
  git branch feat/x
  git switch feat/x
  git switch -c feat/x
  git add AGENTS.md src
  git remote -v
  git stash list
  git tag --list
  git worktree list
  gh pr view 5
  gh pr checks 5
  gh run view 5 --log
  gh run watch 5
  gh auth status
  npm run verify
  npm run test:unit
  npm run test:unit -- tests/unit/indexing.test.ts
  npm ls --all
  npm view astro version
  npm audit
  npm config get registry
  npx prettier --check .
  npx --no-install eslint .
  node tools/dependency-audit/cli.ts
  node --check x.ts
  node --version
  ls docs
  cat README.md
  cat .env.example
  cat .npmrc
  cat tooling.env
  cat docs/environment.md
  cat docs/*.md
  ls *
  echo "npm publish"
  mkdir reports
  cp a.txt b.txt
  cd docs && ls
  npx astro check
  sort x.txt
  mkdir -p src/pages/new
  rg x docs
`);

const BASH_PASS = [
  ...lines(String.raw`
  ls -la 2>/dev/null
  ls 2>&1 | head -5
  npm run lint > /dev/null 2>&1
  FOO=1 npm run build
  SITE_PROFILE=demo npm run build
  env SITE_PROFILE=demo npm run build
  timeout 60 npm run verify
  grep -n "git push --force" docs/roadmap.md
  grep -n ".env" docs/roadmap.md
  command -v node
  echo "$?"
  echo $HOME
  ls "$PWD"
  [ -f README.md ] && echo yes
  test -f x || echo no
  (npm run lint; npm run check)
  npm run lint & npm run check
  ls # npm publish
  git log HEAD@{1}
  set -euo pipefail
  sed -n 1,5p AGENTS.md
  find docs -name '*.md'
  echo '$(npm publish)'
  echo x > notes.txt
`),
  "cat <<'EOF'\nnpm publish\n$(rm -rf /)\nEOF",
  'npm run lint \\\n  --silent',
];

const POWERSHELL_PASS = [
  ...lines(String.raw`
  Get-ChildItem docs
  Get-Content README.md
  Get-Content README.md | Select-Object -First 5
  Get-Content README.md 2>$null
  npm run verify 2>&1
  npm run lint; npm run check
  & git status
  & 'C:\Program Files\Git\cmd\git.exe' status
  Write-Output 'npm publish'
  Write-Output "a ${'`'}"b${'`'}""
  Test-Path docs
  Select-String -Path docs\*.md -Pattern x
  Select-String -Path docs -Pattern .env
  # npm publish
`).filter((line) => !line.startsWith('#')),
  'git status `\n  --short',
];

describe.each(['Bash', 'PowerShell'])('command guard for %s', (tool) => {
  it.each(BOTH_REFUSE)('refuses %j', (command) => {
    expect(judge(tool, command)).toBe('refuse');
  });
  it.each(BOTH_ASK)('asks for %j', (command) => {
    expect(judge(tool, command)).toBe('ask');
  });
  it.each(BOTH_PASS)('does not object to %j', (command) => {
    expect(judge(tool, command)).toBe('pass');
  });
});

describe('command guard for Bash syntax', () => {
  it.each(BASH_REFUSE)('refuses %j', (command) => {
    expect(judge('Bash', command)).toBe('refuse');
  });
  it.each(BASH_ASK)('asks for %j', (command) => {
    expect(judge('Bash', command)).toBe('ask');
  });
  it.each(BASH_PASS)('does not object to %j', (command) => {
    expect(judge('Bash', command)).toBe('pass');
  });
});

describe('command guard for PowerShell syntax', () => {
  it.each(POWERSHELL_REFUSE)('refuses %j', (command) => {
    expect(judge('PowerShell', command)).toBe('refuse');
  });
  it.each(POWERSHELL_ASK)('asks for %j', (command) => {
    expect(judge('PowerShell', command)).toBe('ask');
  });
  it.each(POWERSHELL_PASS)('does not object to %j', (command) => {
    expect(judge('PowerShell', command)).toBe('pass');
  });
});

describe('command guard in general', () => {
  it('checks Monitor like Bash and refuses other tools', () => {
    expect(judge('Monitor', 'npm publish')).toBe('refuse');
    expect(judge('Monitor', 'ls')).toBe('pass');
    expect(judge('Other', 'ls')).toBe('refuse');
  });

  it.each([
    'code-reviewer',
    'security-reviewer',
    'qa-reviewer',
    'business-researcher',
  ])('refuses every command of %s', (agent) => {
    expect(judge('Bash', 'ls', { agent })).toBe('refuse');
    expect(judge('Bash', 'ls', { agent: 'other' })).toBe('pass');
  });

  it('refuses a call without a command', () => {
    expect(judge('Bash', ' ')).toBe('refuse');
    expect(judge('Bash', '', { input: { command: ['ls'] } })).toBe('refuse');
    expect(judge('Monitor', '', { input: { ws: 'x' } })).toBe('refuse');
  });

  it('judges a long command quickly', () => {
    const command = Array.from({ length: 2000 }, () => 'git status').join('; ');
    const start = performance.now();
    expect(judge('Bash', command)).toBe('pass');
    expect(judge('Bash', `${command}; npm publish`)).toBe('refuse');
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
