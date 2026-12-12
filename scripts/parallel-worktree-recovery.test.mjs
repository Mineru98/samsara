import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import './test-helpers/disable-herdr.mjs';
import { listOperations } from '../tools/shared/issue-journal.mjs';

/*
 * 이슈 #263 (설계 32.1, 26.2 T04·T05·T06·T07·T08·T33). 실제 issue-start worktree 와 issue-merge cleanup 을
 * 격리된 임시 저장소에서 여러 프로세스로 동시에 돌린다. GitHub 은 가짜 gh 로 대신한다.
 * 테스트가 띄운 프로세스는 자기 PID 로만 정리한다.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = path.join(ROOT, 'skills', 'issue-start', 'scripts', 'issue-start.mjs');
const MERGE = path.join(ROOT, 'skills', 'issue-merge', 'scripts', 'issue-merge.mjs');
const END = path.join(ROOT, 'skills', 'issue-end', 'scripts', 'issue-end.mjs');
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
const ROUNDS = 5;
const WIDTH = 10;
const RECOVERY_SECRET = `ghp_${'Rx3'.repeat(12)}`;

/**
 * wt·git-wt 만 숨긴 PATH. 이 둘이 든 폴더는 빼고, 그 자리에 나머지 항목을 심볼릭 링크로 둔 임시 폴더를 넣는다.
 * wt 가 git·gh 와 같은 폴더(/usr/bin, /opt/homebrew/bin)에 있어도 git·gh 는 그대로 찾는다(#437).
 */
function pathWithoutWt() {
  const hidden = ['wt', 'git-wt'];
  let shadowRoot = null;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => {
    if (!hidden.some((name) => existsSync(path.join(dir, name)))) return dir;
    if (!shadowRoot) {
      shadowRoot = mkdtempSync(path.join(tmpdir(), 'path-without-wt-'));
      process.on('exit', () => rmSync(shadowRoot, { recursive: true, force: true }));
    }
    const shadow = mkdtempSync(path.join(shadowRoot, 'dir-'));
    for (const name of readdirSync(dir)) {
      if (!hidden.includes(name)) symlinkSync(path.join(dir, name), path.join(shadow, name));
    }
    return shadow;
  });
  return dirs.join(path.delimiter);
}

const PATH_WITHOUT_WT = pathWithoutWt();
const REAL_WT = [process.env.SAMSARA_TEST_WT, 'wt'].filter(Boolean)
  .find((cmd) => /^wt v\d/m.test(spawnSync(cmd, ['--version'], { encoding: 'utf8' }).stdout ?? '')) ?? null;
const NEEDS_WT = REAL_WT ? false : 'not-run: Worktrunk(wt) 없음. SAMSARA_TEST_WT=<wt 경로> 로 실행한다';

/** PATH 앞에 두는 git. SAMSARA_FAULT 가 가리키는 순간에 부모(issue-start·issue-merge)를 SIGKILL 한다. */
const GIT_WRAPPER = `#!/bin/sh
REAL=${REAL_GIT}
case "$SAMSARA_FAULT" in
after-branch)
  if [ "$1" = branch ] && [ "$2" = --no-track ]; then
    "$REAL" "$@" || exit $?
    kill -9 $PPID
    exit 137
  fi;;
after-add)
  if [ "$1" = worktree ] && [ "$2" = add ]; then "$REAL" "$@"; kill -9 $PPID; exit 137; fi;;
before-metadata)
  if [ "$1" = worktree ] && [ "$2" = add ]; then "$REAL" "$@"; s=$?; [ $s = 0 ] && : > "$SAMSARA_FAULT_MARK"; exit $s; fi
  if [ "$1" = worktree ] && [ "$2" = list ] && [ -e "$SAMSARA_FAULT_MARK" ]; then rm -f "$SAMSARA_FAULT_MARK"; "$REAL" "$@"; kill -9 $PPID; exit 137; fi;;
before-remove)
  if [ "$1" = worktree ] && [ "$2" = remove ]; then kill -9 $PPID; exit 137; fi;;
after-remove)
  if [ "$1" = worktree ] && [ "$2" = remove ]; then "$REAL" "$@"; kill -9 $PPID; exit 137; fi;;
before-branch-delete)
  if [ "$1" = branch ] && [ "$2" = -d ]; then kill -9 $PPID; exit 137; fi;;
after-branch-delete)
  if [ "$1" = branch ] && [ "$2" = -d ]; then "$REAL" "$@"; kill -9 $PPID; exit 137; fi;;
fetch-after-push)
  if [ "$1" = push ]; then "$REAL" "$@"; s=$?; [ $s = 0 ] && "$REAL" fetch -q origin; exit $s; fi;;
move-tracking-after-push)
  if [ "$1" = push ]; then "$REAL" "$@"; s=$?; [ $s = 0 ] && "$REAL" update-ref "$SAMSARA_MOVE_REF" "$SAMSARA_MOVE_TO"; exit $s; fi;;
record-push)
  if [ "$1" = push ]; then if [ -e "$SAMSARA_GIT_ADMIN_LOCK" ]; then echo held; else echo free; fi >> "$SAMSARA_PUSH_LOG"; fi;;
no-merge-tree)
  if [ "$1" = merge-tree ]; then echo 'fatal: merge-tree disabled' >&2; exit 128; fi;;
cleanup-observation-failed)
  if [ "$1" = worktree ] && [ "$2" = list ] && [ -n "$SAMSARA_LOCK_OWNERS" ]; then echo 'fatal: ${RECOVERY_SECRET}' >&2; exit 128; fi;;
esac
exec "$REAL" "$@"
`;

/** --import 로 미리 싣는다. Journal 레코드를 SAMSARA_FAULT_JOURNAL_AT 번째로 rename 하기 직전에 자신을 SIGKILL 한다. */
const JOURNAL_FAULT = `import fs from 'node:fs';
const at = Number(process.env.SAMSARA_FAULT_JOURNAL_AT);
const rename = fs.renameSync;
let seen = 0;
fs.renameSync = function renameSync(from, to) {
  if (String(to).includes('/samsara/journal/') && ++seen === at) process.kill(process.pid, 'SIGKILL');
  return rename.call(this, from, to);
};
`;

/**
 * 착수 게이트(#471)는 이슈(열림)와 관계(blockedBy 를 물으면 빈 관계)를 실시간으로 읽고, merge cleanup 은 comments 까지 물어 닫힌 이슈를 받는다.
 */
const GH = `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0;;
  "api --hostname") exit 0;;
  "issue view") case "$*" in
    *blockedBy*) echo "{\\"url\\":\\"https://github.com/o/r/issues/$3\\",\\"parent\\":null,\\"subIssues\\":{\\"nodes\\":[],\\"totalCount\\":0},\\"blockedBy\\":{\\"nodes\\":[],\\"totalCount\\":0},\\"blocking\\":{\\"nodes\\":[],\\"totalCount\\":0}}";;
    *comments*) echo "{\\"number\\":$3,\\"state\\":\\"CLOSED\\",\\"labels\\":[],\\"body\\":\\"\\",\\"comments\\":[]}";;
    *) echo "{\\"number\\":$3,\\"title\\":\\"t\\",\\"state\\":\\"OPEN\\",\\"labels\\":[],\\"body\\":\\"\\",\\"url\\":\\"https://github.com/o/r/issues/$3\\"}";;
  esac;;
  "pr list") n=$(echo "$4" | sed -n 's#^fix/\\([0-9]*\\)-.*#\\1#p'); echo "[{\\"number\\":\${n:-9},\\"state\\":\\"MERGED\\"}]";;
  "pr view") sha=$(git ls-remote origin "refs/heads/fix/$3-s$3" | cut -f1); echo "{\\"headRefOid\\":\\"$sha\\",\\"body\\":\\"\\",\\"comments\\":[]}";;
esac
exit 0
`;

function fixture(t, { issues, git = {}, pathPrefix = '' }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'parallel-worktree-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"}}\n');
  writeFileSync(path.join(bin, 'git'), GIT_WRAPPER);
  writeFileSync(path.join(bin, 'gh'), GH);
  chmodSync(path.join(bin, 'git'), 0o755);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const journalFault = path.join(dir, 'journal-fault.mjs');
  writeFileSync(journalFault, JOURNAL_FAULT);
  const env = {
    ...process.env, HOME: home, PATH: [bin, pathPrefix, PATH_WITHOUT_WT].filter(Boolean).join(path.delimiter),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  delete env.SAMSARA_LOCK_OWNERS;

  const repo = path.join(dir, 'repo');
  const gitIn = (cwd, ...args) => {
    const r = spawnSync(REAL_GIT, args, { cwd, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const g = (...args) => gitIn(repo, ...args);
  gitIn(dir, 'init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git'));
  gitIn(dir, 'init', '-q', '-b', 'main', repo);
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${path.join(dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  g('push', '-q', 'origin', 'main'); g('fetch', '-q', 'origin'); g('remote', 'set-head', 'origin', 'main');
  mkdirSync(path.join(repo, '.issue'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({ git: { baseBranch: 'main', ...git } }));
  for (const n of issues) {
    mkdirSync(path.join(repo, '.issue', String(n)), { recursive: true });
    writeFileSync(path.join(repo, '.issue', String(n), 'issue.json'), JSON.stringify({ number: n, labels: [{ name: 'bug' }], body: '본문\n' }));
  }

  const children = new Set();
  t.after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) process.kill(child.pid, 'SIGKILL');
  });
  const spawnNode = (args, extra = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: repo, env: { ...env, ...extra } });
    children.add(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code, signal) => { children.delete(child); resolve({ code, signal, out, err }); });
  });
  const faultEnv = (fault, n) => {
    if (!fault) return {};
    if (fault.startsWith('journal-')) return { SAMSARA_FAULT_JOURNAL_AT: fault.slice('journal-'.length) };
    return { SAMSARA_FAULT: fault, SAMSARA_FAULT_MARK: path.join(dir, `mark-${String(n).replace(/\W/g, '_')}`) };
  };
  const preload = (fault) => (fault?.startsWith('journal-') ? ['--import', pathToFileURL(journalFault).href] : []);

  const start = (n, { fault, args = [] } = {}) => spawnNode(
    [...preload(fault), START, 'worktree', String(n), '--slug', `s${n}`, '--no-status', ...args], faultEnv(fault, n),
  ).then((r) => ({ n, ...r, keys: keysOf(r.out) }));
  const cleanup = (wt, branch, { fault, args = [] } = {}) => spawnNode(
    [...preload(fault), MERGE, 'cleanup', '--worktree', wt, '--branch', branch, ...args], faultEnv(fault, branch),
  ).then((r) => ({ ...r, json: parseJson(r.out) }));

  const commitIn = (wt, name) => new Promise((resolve) => {
    writeFileSync(path.join(wt, name), `${name}\n`);
    const child = spawn('sh', ['-c', `git add -- '${name}' && git commit -qm '${name}'`], { cwd: wt, env });
    children.add(child);
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => { children.delete(child); resolve({ code, err }); });
  });
  /** PR merge 를 흉내 낸다. 브랜치를 차례로 main 에 합치고 원격에 올린다. */
  const land = (branches) => {
    for (const branch of branches) g('merge', '--no-ff', '-q', '-m', `merge ${branch}`, branch);
    g('push', '-q', 'origin', 'main');
    g('fetch', '-q', 'origin');
  };

  const worktrees = () => {
    const entries = [];
    for (const line of g('worktree', 'list', '--porcelain').split('\n')) {
      if (line.startsWith('worktree ')) entries.push({ path: line.slice('worktree '.length), branch: null });
      else if (line.startsWith('branch refs/heads/')) entries.at(-1).branch = line.slice('branch refs/heads/'.length);
    }
    return entries;
  };
  const branches = () => g('for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').filter(Boolean).sort();
  const records = () => listOperations(repo);
  const pending = () => records().filter((item) => item.error || !['completed', 'failed', 'cancelled'].includes(item.record.status));
  const leftLocks = () => {
    const locks = path.join(repo, '.git', 'samsara', 'locks');
    return existsSync(locks) ? readdirSync(locks).filter((name) => name.endsWith('.lock')) : [];
  };
  const node = (script, args, { fault, cwd = repo, extra = {} } = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...env, ...(fault ? { SAMSARA_FAULT: fault } : {}), ...extra } });
    children.add(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code, signal) => { children.delete(child); resolve({ code, signal, out, err, json: parseJson(out) }); });
  });
  return {
    dir, repo, env, g, gitIn, start, cleanup, commitIn, land, worktrees, branches, records, pending, leftLocks, node,
  };
}

function keysOf(out) {
  return Object.fromEntries([...out.matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
}

function parseJson(out) {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

const range = (from, count) => Array.from({ length: count }, (_, i) => from + i);
const detail = (r) => `exit ${r.code} ${r.signal ?? ''}\n${r.err}\n${r.out}`;

function assertCreated(f, results) {
  for (const r of results) {
    assert.equal(r.code, 0, `#${r.n} ${detail(r)}`);
    assert.ok(existsSync(path.join(r.keys.WORKTREE_PATH, '.issue', String(r.n), 'issue.json')), `#${r.n} 이슈 메타데이터`);
  }
  assert.equal(new Set(results.map((r) => r.keys.BRANCH)).size, results.length, '이슈마다 브랜치 하나');
  assert.equal(new Set(results.map((r) => r.keys.WORKTREE_PATH)).size, results.length, '이슈마다 워크트리 하나');
}

function assertSettled(f) {
  assert.deepEqual(f.pending().map((item) => item.record ? `${item.record.operationType} ${item.record.status}` : item.error), [], '끝나지 않은 Journal 레코드가 없다');
  assert.deepEqual(f.leftLocks(), [], '남은 lock 이 없다');
}

async function parallelRound(t, opts = {}) {
  const first = range(101, WIDTH);
  const second = range(101 + WIDTH, WIDTH);
  const f = fixture(t, { issues: [...first, ...second], ...opts });

  const created = await Promise.all(first.map((n) => f.start(n)));
  assertCreated(f, created);

  const commits = await Promise.all(created.map((r) => f.commitIn(r.keys.WORKTREE_PATH, `work-${r.n}.txt`)));
  for (const c of commits) assert.equal(c.code, 0, c.err);
  f.land(created.map((r) => r.keys.BRANCH));

  const [cleaned, createdLater] = await Promise.all([
    Promise.all(created.map((r) => f.cleanup(r.keys.WORKTREE_PATH, r.keys.BRANCH))),
    Promise.all(second.map((n) => f.start(n))),
  ]);
  cleaned.forEach((r, i) => {
    assert.equal(r.code, 0, `cleanup #${first[i]} ${detail(r)}`);
    assert.equal(r.json?.worktreeRemoved, true, `cleanup #${first[i]} ${r.out}`);
    assert.equal(r.json?.branchDeleted, true, `cleanup #${first[i]} ${r.out}`);
  });
  assertCreated(f, createdLater);

  assert.deepEqual(f.worktrees().map((w) => w.branch).sort(), ['main', ...createdLater.map((r) => r.keys.BRANCH)].sort());
  assert.deepEqual(f.branches(), ['main', ...createdLater.map((r) => r.keys.BRANCH)].sort());
  for (const r of created) assert.equal(f.g('show', `main:work-${r.n}.txt`), `work-${r.n}.txt`, '정리한 이슈의 커밋은 main 에 있다');
  assertSettled(f);
}

for (let round = 1; round <= ROUNDS; round += 1) {
  test(`T05 [native] 서로 다른 ${WIDTH}개 이슈를 병렬로 만들고 커밋하고, 정리와 새 생성 ${WIDTH}개씩을 동시에 돌린다 (라운드 ${round}/${ROUNDS})`, async (t) => {
    await parallelRound(t);
  });
}

test(`T05 [worktrunk(real)] 서로 다른 ${WIDTH}개 이슈를 병렬로 만들고 정리한다`, { skip: NEEDS_WT }, async (t) => {
  const wtBin = path.dirname(path.resolve(REAL_WT === 'wt' ? spawnSync('sh', ['-c', 'command -v wt'], { encoding: 'utf8' }).stdout.trim() : REAL_WT));
  await parallelRound(t, { git: { provider: 'worktrunk' }, pathPrefix: wtBin });
});

test('T04 같은 이슈를 8번 동시에 요청해도 워크트리와 브랜치는 하나다', async (t) => {
  const f = fixture(t, { issues: [201] });
  const results = await Promise.all(range(0, 8).map(() => f.start(201)));
  for (const r of results) assert.equal(r.code, 0, detail(r));
  assert.equal(new Set(results.map((r) => r.keys.WORKTREE_PATH)).size, 1, '모두 같은 워크트리를 가리킨다');
  assert.deepEqual(f.branches(), ['fix/201-s201', 'main']);
  assert.equal(f.worktrees().filter((w) => w.branch === 'fix/201-s201').length, 1);
  assert.deepEqual(readdirSync(f.dir).filter((name) => name.startsWith('repo-issue-201')), ['repo-issue-201']);
  const creates = f.records().filter((item) => item.record?.operationType === 'worktree-create');
  assert.deepEqual(creates.map((item) => item.record.status), ['completed'], '생성 기록은 하나이고 완료다');
  assertSettled(f);
});

test('T06·T07 생성 단계마다 강제 종료해도 다른 이슈는 끝나고, 재실행은 recovery-required 를 거쳐 중복 없이 수렴한다', { skip: process.platform !== 'linux' && 'ADR-007: 자식 생존을 확인할 수 없어 일반 lock 을 자동 회수하지 않는다' }, async (t) => {
  const issues = range(301, WIDTH);
  const faults = {
    301: 'after-branch', 302: 'after-add', 303: 'before-metadata', 304: 'journal-1', 305: 'journal-2', 306: 'journal-3', 307: 'journal-4',
  };
  const f = fixture(t, { issues });

  const first = await Promise.all(issues.map((n) => f.start(n, { fault: faults[n] })));
  for (const r of first) {
    if (faults[r.n]) assert.equal(r.signal, 'SIGKILL', `#${r.n} ${faults[r.n]} 에서 죽어야 한다 ${detail(r)}`);
    else assert.equal(r.code, 0, `#${r.n} ${detail(r)}`);
  }

  const again = await Promise.all(issues.map((n) => f.start(n)));
  const held = [];
  for (const r of again) {
    if (r.code === 7) {
      assert.match(r.out, /^RECOVERY_HOLD=1$/m, `#${r.n}`);
      held.push(r.n);
    } else assert.equal(r.code, 0, `#${r.n} 재실행은 수렴하거나 recovery-required 로 멈춘다 ${detail(r)}`);
  }
  const recoveryRequired = f.records().filter((item) => item.record?.status === 'recovery-required').map((item) => Number(item.record.issueId));
  assert.deepEqual(recoveryRequired.sort(), held.sort(), '멈춘 이슈만 recovery-required 로 남는다');
  for (const n of [301, 302, 303]) assert.ok(held.includes(n), `#${n} 는 일부만 실행돼 승인 없이 이어서 하지 않는다`);
  // Journal 쓰기 직전 종료: 1~3번째는 아무것도 만들기 전이라 처음부터, 4번째는 이미 끝난 생성이라 재조정이 닫는다.
  for (const n of [304, 305, 306, 307]) assert.ok(!held.includes(n), `#${n} 는 승인 없이 수렴한다`);

  const recovered = await Promise.all(held.map((n) => f.start(n, { args: ['--recover'] })));
  for (const r of recovered) assert.equal(r.code, 0, `#${r.n} --recover ${detail(r)}`);

  const finals = await Promise.all(issues.map((n) => f.start(n)));
  assertCreated(f, finals);
  assert.deepEqual(f.branches(), ['main', ...issues.map((n) => `fix/${n}-s${n}`)].sort(), '이슈마다 브랜치 하나, 중복 없음');
  assert.equal(f.worktrees().length, issues.length + 1);
  assert.equal(readdirSync(f.dir).filter((name) => name.startsWith('repo-issue-')).length, issues.length, '경로 중복 없음');
  assertSettled(f);
});

test('cleanup 단계마다 강제 종료해도 브랜치의 커밋은 남고, 재실행은 수렴하거나 recovery-required 를 거쳐 --recover 로 끝난다', { skip: process.platform !== 'linux' && 'ADR-007: 자식 생존을 확인할 수 없어 일반 lock 을 자동 회수하지 않는다' }, async (t) => {
  const issues = range(401, 4);
  const faults = { 401: 'before-remove', 402: 'after-remove', 403: 'before-branch-delete', 404: 'after-branch-delete' };
  const f = fixture(t, { issues });
  const created = await Promise.all(issues.map((n) => f.start(n)));
  assertCreated(f, created);
  for (const r of created) assert.equal((await f.commitIn(r.keys.WORKTREE_PATH, `work-${r.n}.txt`)).code, 0);
  f.land(created.map((r) => r.keys.BRANCH));
  const shaOf = Object.fromEntries(created.map((r) => [r.n, f.g('rev-parse', r.keys.BRANCH)]));

  const first = await Promise.all(created.map((r) => f.cleanup(r.keys.WORKTREE_PATH, r.keys.BRANCH, { fault: faults[r.n] })));
  first.forEach((r, i) => {
    const n = issues[i];
    if (faults[n]) assert.equal(r.signal, 'SIGKILL', `#${n} ${detail(r)}`);
    else assert.equal(r.code, 0, `#${n} ${detail(r)}`);
  });
  for (const n of [402, 403]) {
    assert.equal(f.g('rev-parse', `fix/${n}-s${n}`), shaOf[n], `#${n} 중단 뒤에도 브랜치가 그대로다`);
  }

  const byIssue = Object.fromEntries(created.map((r) => [r.n, r]));
  const again = Object.fromEntries(await Promise.all(issues.map(async (n) => [n, await f.cleanup(byIssue[n].keys.WORKTREE_PATH, byIssue[n].keys.BRANCH)])));
  assert.equal(again[401].code, 0, `제거 전에 멈췄으면 그대로 다시 실행해 끝난다 ${detail(again[401])}`);
  assert.equal(again[401].json?.branchDeleted, true);
  for (const n of [402, 403]) {
    assert.equal(again[n].code, 3, `#${n} ${detail(again[n])}`);
    assert.equal(again[n].json?.holdCode, 'CLEANUP_RECOVERY_REQUIRED', `#${n} ${again[n].out}`);
    assert.equal(f.g('rev-parse', `fix/${n}-s${n}`), shaOf[n], `#${n} 보류는 브랜치를 건드리지 않는다`);
  }
  assert.equal(again[404].json?.holdCode, 'CLEANUP_RECOVERY_REQUIRED', again[404].out);
  const held = f.records().filter((item) => item.record?.operationType === 'worktree-cleanup' && item.record.status === 'recovery-required');
  assert.deepEqual(held.map(({ record }) => record.branch).sort(), ['fix/402-s402', 'fix/403-s403', 'fix/404-s404']);
  for (const { record } of held) assert.equal(record.expectedHeadSha, shaOf[record.issueId]);

  const recover = (n, { fault, head } = {}) => f.cleanup(byIssue[n].keys.WORKTREE_PATH, byIssue[n].keys.BRANCH, {
    fault, args: ['--recover', ...(head ? ['--head', head] : [])],
  });
  const changedHead = f.g('rev-parse', 'main');
  const wrongHead = await recover(402, { head: changedHead });
  assert.equal(wrongHead.json?.holdCode, 'CLEANUP_APPROVAL_MISMATCH', detail(wrongHead));
  f.g('branch', '-f', byIssue[402].keys.BRANCH, changedHead);
  const changedBranch = await recover(402);
  assert.equal(changedBranch.json?.holdCode, 'CLEANUP_RECOVERY_REQUIRED', detail(changedBranch));
  assert.equal(f.g('rev-parse', byIssue[402].keys.BRANCH), changedHead);
  f.g('branch', '-f', byIssue[402].keys.BRANCH, shaOf[402]);

  const unreadable = await recover(403, { fault: 'cleanup-observation-failed' });
  assert.equal(unreadable.json?.holdCode, 'CLEANUP_RECOVERY_REQUIRED', detail(unreadable));
  assert.match(unreadable.json.recovery[0].reasons[0], /fatal: \[REDACTED\]/);
  assert.equal(unreadable.out.includes(RECOVERY_SECRET), false);
  const interruptedAgain = await recover(403, { fault: 'before-branch-delete' });
  assert.equal(interruptedAgain.signal, 'SIGKILL', detail(interruptedAgain));
  const recoveryRecord = f.records().find(({ record }) => record?.branch === byIssue[403].keys.BRANCH && record.status === 'running');
  assert.equal(recoveryRecord?.record.expectedHeadSha, shaOf[403]);

  const recovered = await Promise.all([recover(402, { head: shaOf[402] }), recover(403), recover(404)]);
  for (const [i, r] of recovered.entries()) {
    assert.equal(r.code, 0, detail(r));
    assert.equal(r.json?.worktreeRemoved, true, r.out);
    assert.equal(r.json?.verified, true, r.out);
    assert.equal(r.json?.provider, 'native', r.out);
    assert.equal(r.json?.branchDeleted, true, `중단 전에 지워진 브랜치도 지금 없으면 true 다 ${r.out}`);
  }
  assert.deepEqual(f.branches(), ['main']);
  assert.deepEqual(f.worktrees().map((w) => w.branch), ['main']);
  for (const n of issues) assert.equal(f.g('show', `main:work-${n}.txt`), `work-${n}.txt`, `#${n} 의 커밋은 main 에 있다`);
  assertSettled(f);
});

test('T08·T33 병렬 생성·정리는 다른 에이전트 워크트리, 메인 체크아웃, 정리 대상의 미커밋 변경을 건드리지 않는다', async (t) => {
  const issues = range(501, WIDTH);
  const f = fixture(t, { issues: [...issues, 601, 602] });
  const [dirtyTarget, cleanTarget] = await Promise.all([f.start(601), f.start(602)]);
  assertCreated(f, [dirtyTarget, cleanTarget]);
  assert.equal((await f.commitIn(cleanTarget.keys.WORKTREE_PATH, 'work-602.txt')).code, 0);
  f.land([cleanTarget.keys.BRANCH]);

  const agent = path.join(f.dir, 'other-agent');
  f.g('worktree', 'add', '-q', '-b', 'agent/x', agent, 'main');
  const untouched = {
    [path.join(agent, 'a.txt')]: 'agent edit\n',
    [path.join(agent, 'agent-new.txt')]: 'agent untracked\n',
    [path.join(f.repo, 'a.txt')]: 'main checkout edit\n',
    [path.join(f.repo, 'main-new.txt')]: 'main untracked\n',
    [path.join(dirtyTarget.keys.WORKTREE_PATH, 'a.txt')]: 'issue 601 edit\n',
    [path.join(dirtyTarget.keys.WORKTREE_PATH, 'wip-601.txt')]: 'issue 601 untracked\n',
  };
  for (const [file, body] of Object.entries(untouched)) writeFileSync(file, body);
  const statusBefore = [agent, f.repo, dirtyTarget.keys.WORKTREE_PATH].map((wt) => f.gitIn(wt, 'status', '--porcelain'));

  const [created, dirtyCleanup, cleanCleanup] = await Promise.all([
    Promise.all(issues.map((n) => f.start(n))),
    f.cleanup(dirtyTarget.keys.WORKTREE_PATH, dirtyTarget.keys.BRANCH),
    f.cleanup(cleanTarget.keys.WORKTREE_PATH, cleanTarget.keys.BRANCH),
  ]);
  assertCreated(f, created);
  assert.equal(dirtyCleanup.code, 3, detail(dirtyCleanup));
  assert.ok(dirtyCleanup.json?.askReasons?.includes('미커밋 변경 있음'), dirtyCleanup.out);
  assert.equal(cleanCleanup.code, 0, detail(cleanCleanup));
  assert.equal(cleanCleanup.json?.worktreeRemoved, true);

  for (const [file, body] of Object.entries(untouched)) assert.equal(readFileSync(file, 'utf8'), body, file);
  assert.deepEqual([agent, f.repo, dirtyTarget.keys.WORKTREE_PATH].map((wt) => f.gitIn(wt, 'status', '--porcelain')), statusBefore);
  assert.ok(f.worktrees().some((w) => w.branch === 'agent/x'));
  assert.ok(f.worktrees().some((w) => w.branch === dirtyTarget.keys.BRANCH));
  assertSettled(f);
});

/**
 * 이슈 #320. 생성·정리와 같은 순간에 Git 공용 디렉터리를 바꾸는 나머지 명령을 실제로 돌린다.
 * 증거 미러 push(base 거부 시 evidence 폴백), sync-base, base-tree, preflight 시험 워크트리, pure-tree,
 * issue-end context 의 fetch, 작업 브랜치 push(-u), cleanup 의 원격 브랜치 삭제.
 */
async function sharedDirRound(t) {
  const cleaned = range(701, 4);
  const pushed = range(711, 3);
  const later = range(721, WIDTH - 4);
  const mirrored = range(731, 4);
  const ended = range(741, 2);
  const f = fixture(t, { issues: [...cleaned, ...pushed, ...later, ...ended] });
  f.g('branch', 'side');
  f.gitIn(f.repo, 'worktree', 'add', '-q', '--detach', path.join(f.dir, 'side-wt'), 'side');
  writeFileSync(path.join(f.dir, 'side-wt', 'side.txt'), 'side\n');
  f.gitIn(path.join(f.dir, 'side-wt'), 'add', 'side.txt');
  f.gitIn(path.join(f.dir, 'side-wt'), 'commit', '-qm', 'side');
  f.g('branch', '-f', 'side', f.gitIn(path.join(f.dir, 'side-wt'), 'rev-parse', 'HEAD'));
  f.g('worktree', 'remove', '--force', path.join(f.dir, 'side-wt'));
  for (const n of mirrored) {
    mkdirSync(path.join(f.repo, '.issue', String(n), 'evidence', 'after'), { recursive: true });
    writeFileSync(path.join(f.repo, '.issue', String(n), 'evidence', 'after', 'result.txt'), `evidence ${n}\n`);
  }

  const created = await Promise.all([...cleaned, ...pushed].map((n) => f.start(n)));
  assertCreated(f, created);
  for (const r of created) assert.equal((await f.commitIn(r.keys.WORKTREE_PATH, `work-${r.n}.txt`)).code, 0);
  const toClean = created.filter((r) => cleaned.includes(r.n));
  const toPush = created.filter((r) => pushed.includes(r.n));
  f.land(toClean.map((r) => r.keys.BRANCH));
  for (const r of toClean) f.g('push', '-q', 'origin', r.keys.BRANCH);

  const chain = async (...steps) => {
    const out = [];
    for (const step of steps) out.push(await step());
    return out;
  };
  const [cleanups, createdLater, mirrors, syncs, baseTree, preflights, pureTrees, contexts, branchPushes] = await Promise.all([
    Promise.all(toClean.map((r) => f.cleanup(r.keys.WORKTREE_PATH, r.keys.BRANCH))),
    Promise.all(later.map((n) => f.start(n))),
    Promise.all(mirrored.map((n) => f.node(START, ['evidence-mirror', String(n), '--push']))),
    chain(() => f.node(START, ['sync-base']), () => f.node(START, ['sync-base'])),
    chain(() => Promise.all([f.node(MERGE, ['base-tree']), f.node(MERGE, ['base-tree'])]), () => f.node(MERGE, ['base-tree', '--remove'])),
    Promise.all(range(0, 3).map(() => f.node(MERGE, ['preflight', '--branch', 'side'], { fault: 'no-merge-tree' }))),
    Promise.all(ended.map((n) => chain(
      () => f.node(END, ['pure-tree', '--issue', String(n)]), () => f.node(END, ['pure-tree', '--issue', String(n), '--remove']),
    ))),
    Promise.all(ended.map((n) => f.node(END, ['context', '--issue', String(n)]))),
    Promise.all(toPush.map((r) => f.node(START, ['branch-push'], { cwd: r.keys.WORKTREE_PATH }))),
  ]);

  cleanups.forEach((r, i) => {
    const branch = toClean[i].keys.BRANCH;
    assert.equal(r.code, 0, `cleanup ${branch} ${detail(r)}`);
    assert.equal(r.json?.worktreeRemoved, true, r.out);
    assert.equal(r.json?.branchDeleted, true, r.out);
    assert.equal(r.json?.remoteBranchDeleted, true, r.out);
    assert.equal(f.gitIn(f.repo, 'for-each-ref', `refs/remotes/origin/${branch}`), '', `${branch} 의 원격 추적 ref 도 지워진다`);
  });
  assertCreated(f, createdLater);
  for (const r of mirrors) {
    assert.equal(r.code, 0, `evidence-mirror ${detail(r)}`);
    assert.equal(r.json?.pushed, true, r.out);
  }
  for (const r of syncs) {
    assert.equal(r.code, 0, `sync-base ${detail(r)}`);
    assert.equal(r.json?.ok, true, `sync-base ${r.out}`);
  }
  const [[firstTree, secondTree], removedTree] = baseTree;
  for (const r of [firstTree, secondTree, removedTree]) assert.equal(r.code, 0, `base-tree ${detail(r)}`);
  assert.deepEqual([firstTree.json?.created, secondTree.json?.created].sort(), [false, true], '동시에 돈 base-tree 는 하나가 만들고 하나가 갱신한다');
  assert.equal(removedTree.json?.removed, true);
  for (const r of preflights) {
    assert.equal(r.code, 0, `preflight ${detail(r)}`);
    assert.equal(r.json?.via, 'worktree', r.out);
    assert.equal(r.json?.clean, true, r.out);
  }
  for (const [create, remove] of pureTrees) {
    assert.equal(create.code, 0, `pure-tree ${detail(create)}`);
    assert.equal(create.json?.created, true, create.out);
    assert.equal(remove.code, 0, `pure-tree --remove ${detail(remove)}`);
  }
  for (const r of contexts) assert.equal(r.code, 0, `issue-end context ${detail(r)}`);
  branchPushes.forEach((r, i) => {
    const { BRANCH: branch, WORKTREE_PATH: wt } = toPush[i].keys;
    assert.equal(r.code, 0, `branch-push ${branch} ${detail(r)}`);
    assert.equal(r.json?.pushed, true, r.out);
    assert.equal(f.gitIn(wt, 'rev-parse', '@{u}'), f.gitIn(wt, 'rev-parse', 'HEAD'), `${branch} upstream 이 원격 추적 ref 로 잡힌다`);
  });

  const left = f.worktrees().map((w) => w.branch).sort();
  assert.deepEqual(left, ['main', ...[...toPush, ...createdLater].map((r) => r.keys.BRANCH)].sort(), '임시 워크트리가 남지 않는다');
  assert.deepEqual(f.g('for-each-ref', '--format=%(refname)', 'refs/heads/issue-mirror/'), '', '미러 임시 브랜치가 남지 않는다');
  const behind = spawnSync(REAL_GIT, ['merge-base', '--is-ancestor', 'HEAD', 'refs/remotes/origin/main'], { cwd: f.repo, env: f.env });
  assert.equal(behind.status, 0, 'sync-base 뒤 주 체크아웃은 받아온 main 과 갈라지지 않는다');
  assertSettled(f);
}

for (let round = 1; round <= ROUNDS; round += 1) {
  test(`#320 증거 미러·sync-base·임시 워크트리·fetch·push 를 워크트리 생성·정리와 동시에 돌린다 (라운드 ${round}/${ROUNDS})`, async (t) => {
    await sharedDirRound(t);
  });
}

test('#320 네트워크 push 는 git-admin lock 밖에서 하고, 원격 추적 ref 와 upstream 은 맞춘다', async (t) => {
  const f = fixture(t, { issues: [801, 802] });
  const log = path.join(f.dir, 'push-log');
  const opts = (cwd = f.repo) => ({
    cwd, fault: 'record-push', extra: { SAMSARA_PUSH_LOG: log, SAMSARA_GIT_ADMIN_LOCK: path.join(f.repo, '.git', 'samsara', 'locks', 'git-admin.lock') },
  });
  const [kept, cleaned] = await Promise.all([801, 802].map((n) => f.start(n)));
  assertCreated(f, [kept, cleaned]);
  for (const r of [kept, cleaned]) assert.equal((await f.commitIn(r.keys.WORKTREE_PATH, `work-${r.n}.txt`)).code, 0);
  f.land([cleaned.keys.BRANCH]);
  f.g('push', '-q', 'origin', cleaned.keys.BRANCH);
  for (const n of [801, 802]) {
    mkdirSync(path.join(f.repo, '.issue', String(n), 'evidence', 'after'), { recursive: true });
    writeFileSync(path.join(f.repo, '.issue', String(n), 'evidence', 'after', 'result.txt'), `evidence ${n}\n`);
  }

  const toBase = await f.node(START, ['evidence-mirror', '801', '--push'], opts());
  assert.equal(toBase.json?.mirrorRef, 'main', detail(toBase));
  assert.equal(f.g('rev-parse', 'refs/remotes/origin/main'), f.gitIn(path.join(f.dir, 'origin.git'), 'rev-parse', 'main'), 'base push 뒤 추적 ref 가 원격과 같다');

  writeFileSync(path.join(f.dir, 'origin.git', 'hooks', 'pre-receive'), '#!/bin/sh\nwhile read old new ref; do [ "$ref" = refs/heads/main ] && exit 1; done\nexit 0\n');
  chmodSync(path.join(f.dir, 'origin.git', 'hooks', 'pre-receive'), 0o755);
  const fallback = await f.node(START, ['evidence-mirror', '802', '--push'], opts());
  assert.equal(fallback.json?.mirrorRef, 'evidence/issue-802', detail(fallback));
  assert.equal(f.g('rev-parse', 'refs/remotes/origin/evidence/issue-802'), f.gitIn(path.join(f.dir, 'origin.git'), 'rev-parse', 'evidence/issue-802'));

  const branchPush = await f.node(START, ['branch-push'], opts(kept.keys.WORKTREE_PATH));
  assert.equal(branchPush.json?.pushed, true, detail(branchPush));
  assert.equal(f.gitIn(kept.keys.WORKTREE_PATH, 'rev-parse', '@{u}'), f.gitIn(kept.keys.WORKTREE_PATH, 'rev-parse', 'HEAD'));

  const cleanup = await f.node(MERGE, ['cleanup', '--worktree', cleaned.keys.WORKTREE_PATH, '--branch', cleaned.keys.BRANCH], opts());
  assert.equal(cleanup.json?.remoteBranchDeleted, true, detail(cleanup));
  assert.equal(f.g('for-each-ref', `refs/remotes/origin/${cleaned.keys.BRANCH}`), '', '원격 삭제 뒤 추적 ref 도 없다');

  const pushes = readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual(pushes, ['free', 'free', 'free', 'free', 'free'], 'base·거부된 base·폴백·branch-push·원격 삭제 push 모두 lock 밖이다');
  assertSettled(f);
});

test('#320 sync-base 는 받아오기에 실패하면 낡은 origin/<base> 로 rebase 하지 않고 error 로 알린다', async (t) => {
  const f = fixture(t, { issues: [] });
  const before = f.g('rev-parse', 'HEAD');
  f.g('remote', 'set-url', 'origin', path.join(f.dir, 'missing.git'));
  const r = await f.node(START, ['sync-base']);
  assert.equal(r.json?.ok, false, detail(r));
  assert.equal(r.json?.skipped, 'error', r.out);
  assert.equal(f.g('rev-parse', 'HEAD'), before);
  assertSettled(f);
});

test('#320 push 는 원격 이름 push 처럼 모든 pushurl 로 보내고, pre-push 훅에 원격 이름·URL 과 같은 입력을 넘긴다', async (t) => {
  const f = fixture(t, { issues: [811] });
  const origin = path.join(f.dir, 'origin.git');
  const second = path.join(f.dir, 'second.git');
  f.gitIn(f.dir, 'init', '-q', '--bare', '-b', 'main', second);
  f.g('remote', 'set-url', '--add', '--push', 'origin', origin);
  f.g('remote', 'set-url', '--add', '--push', 'origin', second);
  const hookLog = path.join(f.dir, 'pre-push-log');
  const hook = path.join(f.repo, '.git', 'hooks', 'pre-push');
  const hookSecret = 'local-test-secret-from-pre-push';
  writeFileSync(hook, `#!/bin/sh\necho "args $1 $2" >> '${hookLog}'\ncat >> '${hookLog}'\necho "hook output: $TEST_HOOK_SECRET"\necho "hook error: $TEST_HOOK_SECRET" >&2\n[ ! -e '${path.join(f.dir, 'block')}' ]\n`);
  chmodSync(hook, 0o755);
  const [created] = [await f.start(811)];
  assertCreated(f, [created]);
  const { WORKTREE_PATH: wt, BRANCH: branch } = created.keys;
  assert.equal((await f.commitIn(wt, 'work-811.txt')).code, 0);
  const head = f.gitIn(wt, 'rev-parse', 'HEAD');

  const options = { cwd: wt, extra: { TEST_HOOK_SECRET: hookSecret } };
  const pushed = await f.node(START, ['branch-push'], options);
  assert.equal(pushed.json?.pushed, true, detail(pushed));
  assert.match(pushed.err, /hook output: \[REDACTED\]/);
  assert.match(pushed.err, /hook error: \[REDACTED\]/);
  assert.ok(!`${pushed.out}\n${pushed.err}`.includes(hookSecret));
  for (const remote of [origin, second]) assert.equal(f.gitIn(remote, 'rev-parse', branch), head, `${remote} 에도 push 된다`);
  const line = `refs/heads/${branch} ${head} refs/heads/${branch} ${'0'.repeat(40)}`;
  assert.deepEqual(readFileSync(hookLog, 'utf8').trim().split('\n'), [`args origin ${origin}`, line, `args origin ${second}`, line]);
  assert.equal(f.g('rev-parse', `refs/remotes/origin/${branch}`), head);

  writeFileSync(path.join(f.dir, 'block'), '');
  assert.equal((await f.commitIn(wt, 'work-811-b.txt')).code, 0);
  const blocked = await f.node(START, ['branch-push'], options);
  assert.equal(blocked.json?.pushed, false, detail(blocked));
  assert.match(blocked.json?.error ?? '', /pre-push 훅이 push 를 막았다/);
  assert.match(blocked.json?.error ?? '', /hook error: \[REDACTED\]/);
  assert.ok(!`${blocked.out}\n${blocked.err}`.includes(hookSecret));
  for (const remote of [origin, second]) assert.equal(f.gitIn(remote, 'rev-parse', branch), head, '훅이 막으면 어느 원격에도 push 하지 않는다');
  assertSettled(f);
});

test('#320 push 와 추적 ref 갱신 사이에 lock 밖 쓰기가 추적 ref 를 옮기면 덮지 않고 trackingError 로 알린다', async (t) => {
  const f = fixture(t, { issues: [] });
  f.g('branch', 'side');
  f.gitIn(f.repo, 'commit', '-q', '--allow-empty', '-m', 'moved by someone else');
  const moved = f.g('rev-parse', 'HEAD');
  f.g('reset', '-q', '--hard', 'HEAD~1');
  mkdirSync(path.join(f.repo, '.issue', '812', 'evidence', 'after'), { recursive: true });
  writeFileSync(path.join(f.repo, '.issue', '812', 'evidence', 'after', 'result.txt'), 'evidence 812\n');

  const r = await f.node(START, ['evidence-mirror', '812', '--push'], {
    fault: 'move-tracking-after-push', extra: { SAMSARA_MOVE_REF: 'refs/remotes/origin/main', SAMSARA_MOVE_TO: moved },
  });
  assert.equal(r.json?.pushed, true, detail(r));
  assert.equal(r.json?.mirrorRef, 'main', r.out);
  assert.match(r.json?.trackingError ?? '', /refs\/remotes\/origin\/main 가 push 전 값\([0-9a-f]{40}\)에서 [0-9a-f]{40}\(으\)로 바뀌어 덮지 않았다/);
  assert.equal(f.g('rev-parse', 'refs/remotes/origin/main'), moved, 'lock 밖에서 옮긴 값을 덮지 않는다');
  assert.notEqual(f.gitIn(path.join(f.dir, 'origin.git'), 'rev-parse', 'main'), moved, 'push 자체는 원격에 반영됐다');
  assertSettled(f);
});

test('#320 다른 fetch 가 추적 ref 를 이미 push 한 값으로 맞췄으면 비교 갱신 실패를 알리지 않는다', async (t) => {
  const f = fixture(t, { issues: [] });
  mkdirSync(path.join(f.repo, '.issue', '813', 'evidence', 'after'), { recursive: true });
  writeFileSync(path.join(f.repo, '.issue', '813', 'evidence', 'after', 'result.txt'), 'evidence 813\n');
  const r = await f.node(START, ['evidence-mirror', '813', '--push'], { fault: 'fetch-after-push' });
  assert.equal(r.json?.pushed, true, detail(r));
  assert.equal(r.json?.trackingError, undefined, r.out);
  assert.doesNotMatch(r.err, /덮지 않았다/);
  assert.equal(f.g('rev-parse', 'refs/remotes/origin/main'), f.gitIn(path.join(f.dir, 'origin.git'), 'rev-parse', 'main'));
  assertSettled(f);
});
