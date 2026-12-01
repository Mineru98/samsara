#!/usr/bin/env node
// usage: node repro-217.mjs <samsara checkout>
// /tmp 임시 저장소에 중단된 워크트리 생성, 살아 있는 lock, 소유자가 죽은 lock 을 만든 뒤 조회 명령을 돌린다.
// 조회 전후 저장소·Journal·lock 스냅샷을 비교하고, herdr stub 으로 start-tab.sh 의 중복 기동을 본다.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const checkout = path.resolve(process.argv[2] ?? '.');
const START = path.join(checkout, 'skills/issue-start/scripts/issue-start.mjs');
const LOCK = path.join(checkout, 'skills/issue-start/scripts/issue-lock.mjs');
const START_TAB = path.join(checkout, 'skills/herdr-orch/scripts/start-tab.sh');
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-217-'));
const home = path.join(dir, 'home');
const bin = path.join(dir, 'bin');
fs.mkdirSync(path.join(home, '.issue'), { recursive: true });
fs.mkdirSync(bin);
fs.writeFileSync(path.join(home, '.issue/settings.json'), '{"worktree":{"layout":"sibling"}}\n');
fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ -n "$KILL_AFTER_BRANCH" ] && [ "$1" = worktree ] && [ "$2" = add ]; then
  shift 2; [ "$1" = --track ] && shift
  if [ "$1" = -b ]; then "${REAL_GIT}" branch "$2" "$4" >/dev/null 2>&1; kill -9 $PPID; exit 137; fi
fi
exec "${REAL_GIT}" "$@"
`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho "gh stub: $*" >&2\nexit 1\n', { mode: 0o755 });
const env = {
  ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, HERDR_ENV: '',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const repo = path.join(dir, 'repo');
const run = (cmd, args, extra = {}, cwd = repo) => spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
const g = (...args) => run(REAL_GIT, args);

run(REAL_GIT, ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')], {}, dir);
run(REAL_GIT, ['init', '-q', '-b', 'main', repo], {}, dir);
fs.writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
g('add', '-A'); g('commit', '-qm', 'init');
g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
g('push', '-q', 'origin', 'main'); g('fetch', '-q', 'origin'); g('remote', 'set-head', 'origin', 'main');
fs.mkdirSync(path.join(repo, '.issue/129'), { recursive: true });
fs.writeFileSync(path.join(repo, '.issue/129/issue.json'), JSON.stringify({ number: 129, labels: [{ name: 'bug' }], body: 'x\n' }));
fs.writeFileSync(path.join(repo, '.issue/settings.json'), JSON.stringify({ git: { baseBranch: 'main' } }));

const out = [];
const log = (line = '') => out.push(line);

// 1. 브랜치만 만든 뒤 SIGKILL — Journal 에 running 으로 남은 워크트리 생성
const killed = run(process.execPath, [START, 'worktree', '129', '--slug', 'herdr-tab', '--no-status'], { KILL_AFTER_BRANCH: '1' });
log(`# setup: worktree 129 killed after branch → signal=${killed.signal} status=${killed.status}`);

// 2. 살아 있는 소유자의 lock (issue 901) — 이 스크립트가 띄운 자식이고, 끝에서 그 PID 로만 끈다
const holder = spawn(process.execPath, ['--input-type=module', '-e', `
  import { withLocks } from ${JSON.stringify(LOCK)};
  withLocks([{ scope: 'issue', id: 901 }], () => { process.stdout.write('held\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600000); },
    { cwd: ${JSON.stringify(repo)}, operation: 'repro holder' });
`], { cwd: repo, env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => holder.stdout.once('data', resolve));

// 2b. 같은 lock 을 기다리는 대기자 — pending 기록(*.lock.<token>.tmp)을 남긴다. 끝에서 그 PID 로만 끈다
const waiter = spawn(process.execPath, ['--input-type=module', '-e', `
  import { withLocks } from ${JSON.stringify(LOCK)};
  withLocks([{ scope: 'issue', id: 901 }], () => {}, { cwd: ${JSON.stringify(repo)}, operation: 'repro waiter', timeoutMs: 600000 });
`], { cwd: repo, env, stdio: 'ignore' });
const waitDir = path.join(g('rev-parse', '--path-format=absolute', '--git-common-dir').stdout.trim(), 'samsara', 'locks');
for (let i = 0; i < 200 && !fs.readdirSync(waitDir).some((n) => n.endsWith('.tmp')); i += 1) await new Promise((r) => setTimeout(r, 25));

// 3. 소유자가 끝난 lock (issue 902) — 끝난 자식의 PID 를 기록한다
const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
const lockDir = path.join(g('rev-parse', '--path-format=absolute', '--git-common-dir').stdout.trim(), 'samsara', 'locks');
fs.mkdirSync(lockDir, { recursive: true });
fs.writeFileSync(path.join(lockDir, 'issue-902.lock'), JSON.stringify({
  version: 2, scope: 'issue', id: '902', operation: 'repro dead owner', pid: Number(gone.stdout), thread: 0,
  host: os.hostname(), startToken: 'gone', acquiredAt: new Date(Date.now() - 3_600_000).toISOString(), token: 'dead-owner-token',
}));
const schedDir = path.join(lockDir, '..', 'scheduler');
fs.mkdirSync(schedDir, { recursive: true });
const common = path.dirname(path.dirname(lockDir));
fs.writeFileSync(path.join(schedDir, `${createHash('sha256').update('main').digest('hex').slice(0, 16)}.json`), JSON.stringify({
  schemaVersion: 1, repositoryId: createHash('sha256').update(common).digest('hex').slice(0, 16), baseBranch: 'main', entries: {
    41: { prNumber: 41, issueId: 140, branch: 'fix/140-x', status: 'recovery-required', claimed: false, verdict: 'MERGE', reasons: [], holdReason: null,
      retryCount: 1, lastError: 'MERGE_NOT_OBSERVED', history: [{ status: 'recovery-required', at: '2026-12-01T00:00:00.000Z' }] },
  },
}));
log(`# setup: live lock issue-901 (pid ${holder.pid}), waiter on issue-901 (pid ${waiter.pid}), dead-owner lock issue-902 (pid ${gone.stdout}), scheduler PR #41 recovery-required`);

// herdr: 실제 세션 대신 issue-901 agent 하나가 working 인 stub
const hb = path.join(dir, 'herdr-bin');
fs.mkdirSync(hb);
fs.writeFileSync(path.join(hb, 'herdr'), `#!/usr/bin/env bash
echo "herdr $*" >> "${dir}/herdr-calls.log"
case "$1 $2" in
  "agent list") echo '{"result":{"agents":[{"name":"issue-901","pane_id":"w1:p5","tab_id":"w1:t5","agent":"claude","agent_status":"working","cwd":"${repo}","foreground_cwd":"${repo}"}]}}';;
  "tab create") echo '{"result":{"tab":{"tab_id":"w1:tNEW"},"root_pane":{"pane_id":"w1:pNEW"}}}';;
  "pane get") echo '{"result":{"pane":{"agent":"claude","agent_status":"idle"}}}';;
  "pane read") echo '';;
  *) echo '{"result":{}}';;
esac
`, { mode: 0o755 });
env.PATH = `${hb}:${env.PATH}`;

function snapshot() {
  const common = g('rev-parse', '--path-format=absolute', '--git-common-dir').stdout.trim();
  const files = [];
  const walk = (p) => {
    if (!fs.existsSync(p)) return;
    for (const name of fs.readdirSync(p).sort()) {
      const f = path.join(p, name);
      const st = fs.lstatSync(f);
      if (st.isDirectory()) walk(f);
      else files.push(`${path.relative(common, f)} ${st.mtimeMs} ${createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 12)}`);
    }
  };
  walk(path.join(common, 'samsara'));
  const index = `${fs.statSync(path.join(common, 'index')).mtimeMs} ${createHash('sha256').update(fs.readFileSync(path.join(common, 'index'))).digest('hex').slice(0, 12)}`;
  return [...files, `index ${index}`, `status ${g('--no-optional-locks', 'status', '--porcelain', '--ignored').stdout.replace(/\n/g, ' | ')}`,
    `worktrees ${g('worktree', 'list', '--porcelain').stdout.replace(/\n/g, ' | ')}`, `refs ${g('for-each-ref').stdout.replace(/\n/g, ' | ')}`].join('\n');
}

const before = snapshot();
for (const args of [['operations'], ['doctor', '--offline'], ['locks'], ['worktrees'], ['queue'], ['agents'],
  ['operations', '--json'], ['doctor', '--offline', '--json'], ['locks', '--json'], ['worktrees', '--json'], ['queue', '--json'], ['agents', '--json']]) {
  const r = run(process.execPath, [START, ...args]);
  log(`\n$ issue-start.mjs ${args.join(' ')}   → exit ${r.status}`);
  log((r.stdout + r.stderr).trimEnd());
}
const after = snapshot();
log(`\n# 조회 전후 저장소·Journal·lock 스냅샷 ${before === after ? '같음' : '다름'}`);
if (before !== after) log(`--- before\n${before}\n--- after\n${after}`);

// 4. herdr-orch: issue-901 agent 가 이미 working 인데 start-tab.sh 로 다시 띄운다. 비교로 agent 가 없는 issue-903
const tabCreates = () => (fs.existsSync(path.join(dir, 'herdr-calls.log')) ? fs.readFileSync(path.join(dir, 'herdr-calls.log'), 'utf8') : '')
  .split('\n').filter((l) => l.startsWith('herdr tab create')).length;
for (const issue of [901, 903]) {
  const createdBefore = tabCreates();
  const st = run('bash', [START_TAB, `issue-${issue}`, `#${issue} start: x`, `/issue-start #${issue}`], { HERDR_WORKSPACE_ID: 'w1', HERDR_ENV: '1' });
  log(`\n$ start-tab.sh issue-${issue} ...   (issue-901 agent 가 working)   → exit ${st.status}`);
  log((st.stdout + st.stderr).trimEnd());
  log(`# herdr tab create 호출 ${tabCreates() - createdBefore}회`);
}

waiter.kill('SIGTERM');
await new Promise((resolve) => waiter.once('exit', resolve));
holder.kill('SIGTERM');
await new Promise((resolve) => holder.once('exit', resolve));
fs.rmSync(dir, { recursive: true, force: true });
console.log(out.join('\n').replaceAll(dir, '<tmp>').replaceAll(checkout, '<checkout>'));
