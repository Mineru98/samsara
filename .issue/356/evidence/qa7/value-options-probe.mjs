#!/usr/bin/env node
// 모든 스킬 CLI 의 값 옵션 전수 탐침(#356 X03 확장, QA cycle 5 Y02 J02 빈 값 행 추가). 사용: node value-options-probe.mjs <저장소 경로>
// 값이 빠진 옵션(뒤에 다른 옵션이 오거나 끝남), 빈 문자열 값, 허용 밖 값이 exit 2, 첫 줄 ✗ 원인(옵션 이름 또는 받은 값), 사용법, gh 0회인지 본다.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(process.argv[2] ?? '.');
const home = mkdtempSync(path.join(os.tmpdir(), 'x03-probe-'));
if (!home.startsWith(os.tmpdir())) throw new Error('HOME 미격리');
const work = path.join(home, 'work');
const bin = path.join(home, 'bin');
const ghLog = path.join(home, 'gh.log');
mkdirSync(bin);
mkdirSync(path.join(home, '.issue'));
writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"}}');
for (const name of ['gh', 'herdr']) {
  writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${ghLog}"\nexit 1\n`);
  chmodSync(path.join(bin, name), 0o755);
}
const env = {
  ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), PATH: `${bin}${path.delimiter}${process.env.PATH}`, HERDR_WORKSPACE_ID: 'w1',
};
const git = (...args) => spawnSync('git', args, { cwd: work, env, encoding: 'utf8' });
mkdirSync(work);
git('init', '-q', '-b', 'main');
git('-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');

const S = 'skills/issue-start/scripts/issue-start.mjs';
const C = 'skills/issue-create/scripts/issue-create.mjs';
const E = 'skills/issue-end/scripts/issue-end.mjs';
const M = 'skills/issue-merge/scripts/issue-merge.mjs';
const V = 'skills/issue-version/scripts/issue-version.mjs';
const R = 'skills/issue-review/scripts/issue-review.mjs';
const G = 'skills/gh-setup/scripts/gh-env.mjs';
const P = 'skills/gh-setup/scripts/gh_env.py';
const K = 'skills/github-issue-pr-convention/scripts/convention.mjs';
const A = 'skills/issue-create/scripts/attribution-cleanup.mjs';
const W = 'skills/issue-watch/scripts/watchdog.sh';
const WD = ['--repo', work, '--version', '1.2.3', '--orch', 'o', '--workspace', 'w1'];

// [CLI, 인자, 첫 줄에 있어야 할 말(옵션 이름 또는 받은 값)]
const missing = [
  [C, ['create', '--title', '--dry-run'], '--title'],
  [C, ['create', '--title', 't', '--body-file', '--dry-run'], '--body-file'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--label', '--dry-run'], '--label'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--request-file', '--dry-run'], '--request-file'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--duplicate-review-file', '--dry-run'], '--duplicate-review-file'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--duplicate-decision-id', '--dry-run'], '--duplicate-decision-id'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--assignee', '--dry-run'], '--assignee'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--bump', '--dry-run'], '--bump'],
  [C, ['label', '5', '--remove-label', '--dry-run'], '--remove-label'],
  [C, ['search', 'q', '--limit', '--repo', 'o/n'], '--limit'],
  [C, ['search', 'q', '--repo'], '--repo'],
  [C, ['unlabeled', '--state', '--limit', '5'], '--state'],
  [C, ['ensure-label', 'x', '--color', '--desc', 'd'], '--color'],
  [C, ['ensure-label', 'x', '--desc'], '--desc'],
  [S, ['guard', '--message', '--issue', '1'], '--message'],
  [S, ['environment', '1', '--approve-hook', '--timeout', '5'], '--approve-hook'],
  [S, ['environment', '1', '--approve-cache'], '--approve-cache'],
  [S, ['environment', '1', '--revoke-hook'], '--revoke-hook'],
  [S, ['environment', '1', '--revoke-cache'], '--revoke-cache'],
  [S, ['environment', '1', '--approve-hook', 'h', '--timeout'], '--timeout'],
  [S, ['environment', '1', '--revoke-hook', '--approve-hook', 'pre-start:setup'], '--revoke-hook'],
  [S, ['environment', '1', '--approve-cache', '--revoke-cache', 'node_modules'], '--approve-cache'],
  [S, ['commit-check', '--scanner'], '--scanner'],
  [S, ['evidence-urls', '1', '--mirrorRef', '--base', 'main'], '--mirrorRef'],
  [E, ['context', '--base', '--issue', '1'], '--base'],
  [E, ['urls', '--issue', '1', '--mirrorRef'], '--mirrorRef'],
  [E, ['commit-check', '--issue', '1', '--scanner'], '--scanner'],
  [E, ['pure-tree', '--issue', '1', '--ref', '--remove'], '--ref'],
  [M, ['close', '--issue', '5', '--comment-file', '--no-status'], '--comment-file'],
  [M, ['resolve', '--worktree', '--continue'], '--worktree'],
  [M, ['merge', '--pr', '5', '--head', '--method', 'squash'], '--head'],
  [M, ['preflight', '--branch', '--onto', 'x'], '--branch'],
  [V, ['notes', '--from', '--to', 'HEAD'], '--from'],
  [V, ['notes', '--to', '--out', 'n.md'], '--to'],
  [V, ['notes', '--version', '--out', 'n.md'], '--version'],
  [V, ['notes', '--out'], '--out'],
  [V, ['release', 'v1.0.0', '--notes-file', '--dry-run'], '--notes-file'],
  [R, ['skip', '--issue', '--reason', 'x'], '--issue'],
  [G, ['plan', '--os', '--dry-run'], '--os'],
  [P, ['plan', '--downloader', '--dry-run'], '--downloader'],
  [K, ['scan', '--flavor', '--cwd', '.'], '--flavor'],
  [K, ['scan', '--cwd', '--flavor', 'claude'], '--cwd'],
  [A, ['--repo', '--apply'], '--repo'],
  [W, ['--repo', '--version', '1.2.3', '--orch', 'o', '--workspace', 'w1'], '--repo'],
  [W, [...WD, '--interval', '--rounds', '1'], '--interval'],
  [W, [...WD, '--state-dir'], '--state-dir'],
];
const invalid = [
  [C, ['search', 'q', '--limit', 'abc'], 'abc'],
  [C, ['search', 'q', '--limit', '0'], '0'],
  [C, ['unlabeled', '--state', 'bogus'], 'bogus'],
  [C, ['ensure-label', 'x', '--color', 'zzz'], 'zzz'],
  [C, ['create', '--title', 't', '--body-file', 'b.md', '--bump', 'bogus', '--dry-run'], 'bogus'],
  [S, ['environment', '1', '--approve-hook', 'h', '--timeout', 'abc'], 'abc'],
  [S, ['environment', '1', '--approve-hook', 'h', '--timeout', '86401'], '86401'],
  [S, ['commit-check', '--scanner', 'bogus'], 'bogus'],
  [E, ['commit-check', '--issue', '1', '--scanner', 'bogus'], 'bogus'],
  [M, ['merge', '--pr', '5', '--head', 'abc1234', '--method', 'bogus'], 'bogus'],
  [M, ['resolver', 'run', '--runner', 'bogus'], 'bogus'],
  [V, ['notes', '--version', 'bogus'], 'bogus'],
  [R, ['skip', '--issue', '0', '--reason', 'x'], '0'],
  [K, ['scan', '--flavor', 'bogus'], 'bogus'],
  [W, [...WD.slice(0, 2), '--version', 'abc', ...WD.slice(4)], 'abc'],
  [W, [...WD, '--interval', 'abc'], 'abc'],
  [W, [...WD, '--issues', 'x1'], 'x1'],
  [S, ['base', '--set', 'a b'], 'a b'],
  [S, ['base', '--set', 'x..y'], 'x..y'],
];
const withEmpty = ([cli, args, needle]) => {
  const at = args.indexOf(needle);
  return [cli, [...args.slice(0, at + 1), '', ...args.slice(at + 1)], needle];
};
const empty = [
  ...missing.map(withEmpty),
  [E, ['context', '--base', ''], '--base'],
  [E, ['commit-check', '--base', ''], '--base'],
  [E, ['pure-tree', '--issue', '9', '--ref', ''], '--ref'],
  [M, ['inventory', '--base', ''], '--base'],
  [M, ['candidates', '--base', ''], '--base'],
  [S, ['worktree', '20', '--slug', '', '--dry-run', '--allow-pending-predecessors'], '--slug'],
  [V, ['notes', '--from', ''], '--from'],
  [S, ['base', '--set', ''], '--set'],
  [S, ['base', '--default', ''], '--default'],
];

const run = (cli, args) => {
  rmSync(ghLog, { force: true });
  const file = path.join(repo, cli);
  const [cmd, argv] = cli.endsWith('.sh') ? ['bash', [file, ...args]] : cli.endsWith('.py') ? ['python3', [file, ...args]] : ['node', [file, ...args]];
  const r = spawnSync(cmd, argv, { cwd: work, env, encoding: 'utf8', input: '', timeout: 30000 });
  let gh = 0;
  try { gh = readFileSync(ghLog, 'utf8').split('\n').filter(Boolean).length; } catch {}
  return { ...r, gh };
};

const branches = () => git('branch', '--list').stdout;
const before = branches();
let fail = 0;
let total = 0;
for (const [kind, cases] of [['missing', missing], ['empty', empty], ['invalid', invalid]]) {
  for (const [cli, args, needle] of cases) {
    total += 1;
    const r = run(cli, args);
    const first = (r.stderr ?? '').split('\n')[0];
    const checks = {
      exit2: r.status === 2,
      cause: first.startsWith('✗') && first.includes(needle),
      usage: /\n사용법|^사용법/m.test(r.stderr ?? ''),
      gh0: r.gh === 0,
    };
    const ok = Object.values(checks).every(Boolean);
    if (!ok) fail += 1;
    const bad = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(',');
    console.log(`${ok ? 'PASS' : 'FAIL'} [${kind}] ${path.basename(cli)} ${args.map((a) => (a === '' ? "''" : a)).join(' ').replaceAll(work, '<work>')} -> exit=${r.status} gh=${r.gh}${bad ? ` 실패=${bad}` : ''} | ${first.slice(0, 150)}`);
  }
}
const sideEffect = branches() !== before;
console.log(`\nTOTAL=${total} PASS=${total - fail} FAIL=${fail} BRANCHES_CHANGED=${sideEffect ? 1 : 0}`);
rmSync(home, { recursive: true, force: true });
