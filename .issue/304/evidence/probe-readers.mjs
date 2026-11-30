#!/usr/bin/env node
// usage: node probe-readers.mjs <checkout>
// 임시 HOME·임시 저장소에서 설정 reader 들이 실제로 어떤 값을 쓰는지 출력한다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const checkout = path.resolve(process.argv[2] ?? '.');
const url = (rel) => pathToFileURL(path.join(checkout, rel)).href;
const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-304-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(path.join(home, '.issue'), { recursive: true });
  fs.mkdirSync(bin);
  const tools = {
    git: `#!/bin/sh\nif [ "$1" = --version ]; then echo "git version 2.43.0"; else exec ${realGit} "$@"; fi\n`,
    gh: '#!/bin/sh\nif [ "$1" = --version ]; then echo "gh version 2.102.0 (2026-10-01)"; exit 0; fi\ncase "$1 $2" in\n  "auth status") exit 0;;\n  "issue view") echo \'{"number":1,"state":"CLOSED","labels":[]}\';;\n  "pr list") echo \'[{"number":9,"state":"MERGED"}]\';;\nesac\nexit 0\n',
    herdr: '#!/bin/sh\necho "herdr 0.9.3"\n',
    ocr: '#!/bin/sh\necho "open-code-review v1.14.4"\n',
    codex: '#!/bin/sh\nexit 0\n',
    claude: '#!/bin/sh\nexit 0\n',
  };
  for (const [name, body] of Object.entries(tools)) {
    fs.writeFileSync(path.join(bin, name), body);
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const util of ['dirname', 'uname']) {
    fs.symlinkSync(spawnSync('/bin/sh', ['-c', `command -v ${util}`], { encoding: 'utf8' }).stdout.trim(), path.join(bin, util));
  }
  const ext = path.join(home, '.local', 'share', 'gh', 'extensions', 'gh-attach');
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, 'manifest.yml'), 'owner: sudosubin\nname: gh-attach\ntag: v0.4.3\n');

  const env = { HOME: home, USERPROFILE: home, PATH: bin, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  spawnSync(realGit, ['init', '-q', '-b', 'main', repo], { env });
  fs.writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  spawnSync(realGit, ['add', '-A'], { cwd: repo, env });
  spawnSync(realGit, ['commit', '-qm', 'init'], { cwd: repo, env });
  spawnSync(realGit, ['worktree', 'add', '-q', '-b', 'fix/1-x', path.join(dir, 'wt')], { cwd: repo, env });
  return { dir, home, repo, env, wt: path.join(dir, 'wt') };
}

const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

function inRepo(s, code) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: s.repo, env: s.env, encoding: 'utf8' });
  const warn = r.stderr.split('\n').find((l) => l.startsWith('!'));
  if (r.stdout.trim()) return warn ? `${r.stdout.trim()} | ${warn}` : r.stdout.trim();
  return `exit ${r.status}: ${r.stderr.split('\n').find((l) => /SETTINGS_[A-Z_]+:|Error:/.test(l) && !/throw/.test(l))?.trim()}`;
}

const firstLine = (text) => text.trim().split('\n').filter(Boolean).join(' | ');

function readers(s) {
  const mode = spawnSync(process.execPath, [path.join(checkout, 'skills/issue-create/scripts/issue-create.mjs'), 'mode'], { cwd: s.repo, env: s.env, encoding: 'utf8' });
  const hook = spawnSync('/bin/sh', [path.join(checkout, 'hooks/check-cli.sh')], { cwd: s.repo, env: s.env, encoding: 'utf8' });
  const resolve = spawnSync(process.execPath, [path.join(checkout, 'skills/issue-merge/scripts/issue-merge.mjs'), 'resolve', '--worktree', s.wt, '--continue', '--base', 'main'], { cwd: s.repo, env: s.env, encoding: 'utf8' });
  let autoProceed;
  try {
    const r = JSON.parse(resolve.stdout);
    autoProceed = `committed=${r.committed} autoProceed=${r.autoProceed}${resolve.stderr.trim() ? ` | ${resolve.stderr.trim()}` : ''}`;
  } catch {
    autoProceed = `exit ${resolve.status}: ${resolve.stderr.trim().split('\n').find((l) => /SETTINGS_|Error:/.test(l))?.trim()}`;
  }
  return {
    'issue.createMode (issue-create mode)': firstLine(`${mode.stderr}\n${mode.stdout}`),
    'provider.type (createTracker)': inRepo(s, `const m = await import(${JSON.stringify(url('skills/issue-start/scripts/issue-tracker.mjs'))}); console.log(m.createTracker(process.cwd()).provider);`),
    'docs.type (publishDocumentation)': inRepo(s, `const m = await import(${JSON.stringify(url('skills/issue-start/scripts/issue-docs.mjs'))}); const r = m.publishDocumentation({ root: process.cwd(), key: '1', reportFile: '/nonexistent/report.md' }); console.log(r.skipped ? 'none (게시 건너뜀)' : /SETTINGS_/.test(r.warning) ? '경고: ' + r.warning : 'confluence (' + r.warning + ')');`),
    'worktree.layout (getWorktreeLayout)': inRepo(s, `const m = await import(${JSON.stringify(url('skills/issue-start/scripts/issue-common.mjs'))}); console.log(String(m.getWorktreeLayout({ root: process.cwd() })));`),
    'merge.resolverRunner (chooseRunner)': inRepo(s, `const m = await import(${JSON.stringify(url('skills/issue-merge/scripts/issue-merge-resolver.mjs'))}); const c = m.chooseRunner(); console.log(c.runner + ' (source=' + (c.source ?? (c.needsChoice ? 'needsChoice' : '-')) + ')');`),
    'git.provider (check-cli, wt 미설치)': /worktrunk/.test(hook.stdout) ? 'wt 설치 안내 있음 → worktrunk·auto 로 읽음' : 'wt 설치 안내 없음 → native 로 읽음',
    'merge.autoProceed (issue-merge resolve --continue)': autoProceed,
  };
}

const scenarios = [
  {
    name: 'A. 사용자 설정과 저장소 설정이 다르면 저장소 설정이 이긴다',
    expect: '저장소 값: direct / jira / confluence / children / codex / worktrunk',
    setup: (s) => {
      put(path.join(s.home, '.issue/settings.json'), {
        worktree: { layout: 'sibling' }, issue: { createMode: 'issue-first' }, provider: { type: 'github' },
        docs: { type: 'none' }, merge: { resolverRunner: 'claude' }, git: { provider: 'native' },
      });
      put(path.join(s.repo, '.issue/settings.json'), {
        worktree: { layout: 'children' }, issue: { createMode: 'direct' }, provider: { type: 'jira' },
        docs: { type: 'confluence' }, merge: { resolverRunner: 'codex' }, git: { provider: 'worktrunk' },
      });
    },
  },
  {
    name: 'B. 사용자 설정의 잘못된 값',
    expect: 'createMode 경고+issue-first, provider 는 SETTINGS_INVALID 로 멈춤, docs 는 게시 경고, layout null(다시 묻기), runner 경고 뒤 질문, git.provider native',
    setup: (s) => {
      put(path.join(s.home, '.issue/settings.json'), {
        worktree: { layout: 'nested' }, issue: { createMode: 'issue_first' }, provider: { type: 'jria' },
        docs: { type: 'confluense' }, merge: { resolverRunner: 'gpt' }, git: { provider: 'wortkrunk' },
      });
    },
    skip: ['merge.autoProceed (issue-merge resolve --continue)'],
  },
  {
    name: 'C. merge.autoProceed 가 허용되지 않는 값',
    expect: '경고 뒤 false',
    setup: (s) => put(path.join(s.home, '.issue/settings.json'), { merge: { autoProceed: 'no' } }),
    only: ['merge.autoProceed (issue-merge resolve --continue)'],
  },
  {
    name: 'C2. 저장소 설정을 읽을 수 없음(EISDIR)',
    expect: 'merge.autoProceed 는 경고 뒤 false',
    setup: (s) => {
      fs.mkdirSync(path.join(s.repo, '.issue/settings.json'), { recursive: true });
    },
    only: ['merge.autoProceed (issue-merge resolve --continue)'],
  },
];

const head = spawnSync(realGit, ['-C', checkout, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
console.log(`# probe-readers @ ${head}\n`);
for (const sc of scenarios) {
  const s = sandbox();
  try {
    sc.setup(s);
    console.log(`## ${sc.name}`);
    console.log(`기대: ${sc.expect}`);
    for (const [k, v] of Object.entries(readers(s))) {
      if ((!sc.only || sc.only.includes(k)) && !sc.skip?.includes(k)) console.log(`- ${k}: ${v}`);
    }
    console.log('');
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
}

const dup = spawnSync(realGit, ['-C', checkout, 'grep', '-nE',
  "CREATE_MODES = \\[|PROVIDERS = \\[|DOC_TYPES = \\[|WORKTREE_LAYOUTS = \\[|RUNNERS = \\[|provider \\?\\? 'native'|raw\\.type : '|mode: 'issue-first'",
  '--', 'tools/shared', 'hooks', 'skills/issue-create/scripts/issue-create.mjs', 'skills/issue-merge/scripts/issue-merge-resolver.mjs'], { encoding: 'utf8' });
console.log('## D. 스키마 밖에 남은 허용값·기본값 (git grep)');
console.log(dup.stdout.trim() || '(없음)');
