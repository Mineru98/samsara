import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = tmpdir();

const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));
const LOCK_MODULE = fileURLToPath(new URL('./issue-lock.mjs', import.meta.url));
const DOC = fileURLToPath(new URL('../references/observe.md', import.meta.url));
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

/** 브랜치 생성 직후 부모(issue-start)를 SIGKILL 한다. */
const GIT_WRAPPER = `#!/bin/sh
if [ -n "$FAIL_GIT_OPERATION" ] && [ "$FAIL_GIT_OPERATION" = "$1" ]; then
  printf 'git diagnostic: %s\\n' "$OBSERVE_TEST_TOKEN" >&2
  exit 1
fi
if [ -n "$KILL_AFTER_BRANCH" ] && [ "$1" = branch ] && [ "$2" = --no-track ]; then
  "${REAL_GIT}" "$@" || exit $?
  kill -9 $PPID
  exit 137
fi
exec "${REAL_GIT}" "$@"
`;

function fixture(t, { agents = [], openIssues = null } = {}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-observe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  mkdirSync(bin);
  // native Provider 의 흐름을 본다. 미설정은 장비에 wt 가 있으면 Worktrunk 를 고르므로 명시한다(#435).
  writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"},"git":{"provider":"native"}}\n');
  writeFileSync(path.join(bin, 'git'), GIT_WRAPPER);
  writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({ result: { agents } }));
  writeFileSync(path.join(bin, 'herdr'), `#!/bin/sh
echo "herdr $*" >> "${dir}/calls.log"
case "$HERDR_ERROR_STREAM" in
  stdout) printf 'herdr diagnostic: %s\\n' "$OBSERVE_TEST_TOKEN"; exit 1 ;;
  stderr) printf 'herdr diagnostic: %s\\n' "$OBSERVE_TEST_TOKEN" >&2; exit 1 ;;
esac
[ "$1 $2" = "agent list" ] && [ ! -e "${dir}/herdr-down" ] && exec cat "${dir}/agents.json"
exit 1
`);
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo "gh $*" >> "${dir}/calls.log"
case "$1 $2 $3 $4" in 'api --hostname github.com repos/o/r/pulls?state=open&per_page=100&page=1') exit 0 ;; esac
[ "$1 $2" = "issue list" ] && [ -e "${dir}/open-issues.json" ] && exec cat "${dir}/open-issues.json"
[ "$1 $2" = "issue view" ] && [ -d "${dir}/rest" ] && { echo 'GraphQL: API rate limit already exceeded' >&2; exit 1; }
case "$*" in *blockedBy*) [ "$1 $2" = "issue view" ] && [ -e "${dir}/issues/$3.json" ] && { [ -e "${dir}/issues/$3.rel.json" ] && exec cat "${dir}/issues/$3.rel.json"; printf '{"url":"https://github.com/o/r/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\\n' "$3"; exit 0; };; esac
[ "$1 $2" = "issue view" ] && [ -e "${dir}/issues/$3.json" ] && exec cat "${dir}/issues/$3.json"
[ "$1 $2" = "issue view" ] && [ -e "${dir}/issues/$3.missing" ] && { echo "GraphQL: Could not resolve to an issue or pull request with the number of $3." >&2; exit 1; }
case "$1 $2" in
  'pr list'|'pr view')
    if [ -e "${dir}/pulls-rate-limited" ]; then echo 'GraphQL: API rate limit already exceeded' >&2; exit 1; fi
    if [ -e "${dir}/pulls.json" ]; then
      exec node -e 'const rows = require(process.argv[1]); const number = Number(process.argv[2]);
        const fields = process.argv.slice(3).join(" ");
        const value = number ? { statusCheckRollup: rows.find(p => p.number === number)?.statusCheckRollup }
          : fields.includes("statusCheckRollup") ? rows : rows.map(({ statusCheckRollup, ...pr }) => pr);
        console.log(JSON.stringify(value));' "${dir}/pulls.json" "$3" "$@"
    fi;;
  'api --hostname')
    if [ "$3" = github.com ]; then
      case "$4" in
        'repos/o/r') echo '{"full_name":"o/r"}'; exit 0;;
        'repos/o/r/pulls?state=all&'*) exec cat "${dir}/pulls-rest.json";;
        repos/o/r/issues/*)
          endpoint="\${4#repos/o/r/issues/}"; endpoint="\${endpoint%%\\?*}"
          if [ -f "${dir}/rest/$endpoint.json" ]; then exec cat "${dir}/rest/$endpoint.json"; fi;;
      esac
    fi;;
esac
echo "gh: injected failure" >&2; exit 1
`);
  if (openIssues) writeFileSync(path.join(dir, 'open-issues.json'), JSON.stringify(openIssues));
  // #471: worktree 는 착수 게이트를 트래커에 실시간으로 묻는다. 픽스처 이슈 #129 는 선행 없는 열린 이슈다.
  mkdirSync(path.join(dir, 'issues'), { recursive: true });
  writeFileSync(path.join(dir, 'issues', '129.json'), JSON.stringify({
    number: 129, title: 'herdr tab', state: 'OPEN', labels: [{ name: 'bug' }], body: 'x\n', url: 'https://github.com/o/r/issues/129',
  }));
  for (const name of ['git', 'herdr', 'gh']) chmodSync(path.join(bin, name), 0o755);
  const env = {
    ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, SAMSARA_LOCK_OWNERS: '',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const sh = (cwd, cmd, args, extra = {}) => {
    const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
  };
  const g = (...args) => {
    const r = sh(repo, REAL_GIT, args);
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`);
    return r.out.trim();
  };
  sh(dir, REAL_GIT, ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')]);
  sh(dir, REAL_GIT, ['init', '-q', '-b', 'main', repo]);
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${path.join(dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  g('push', '-q', 'origin', 'main'); g('fetch', '-q', 'origin'); g('remote', 'set-head', 'origin', 'main');
  mkdirSync(path.join(repo, '.issue/129'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/129/issue.json'), JSON.stringify({ number: 129, labels: [{ name: 'bug' }], body: 'x\n' }));
  writeFileSync(path.join(repo, '.issue/settings.json'), JSON.stringify({ git: { baseBranch: 'main' } }));
  const common = g('rev-parse', '--path-format=absolute', '--git-common-dir');

  const start = (args, extra) => sh(repo, process.execPath, [SCRIPT, ...args], extra);
  const json = (args) => {
    const r = start([...args, '--json']);
    assert.equal(r.code, 0, r.err);
    return JSON.parse(r.out);
  };
  const interruptWorktree = () => {
    const r = start(['worktree', '129', '--slug', 'herdr-tab', '--no-status'], { KILL_AFTER_BRANCH: '1' });
    assert.equal(r.signal, 'SIGKILL', r.err);
    if (process.platform !== 'linux') {
      for (const name of ['issue-129.lock', 'git-admin.lock']) rmSync(path.join(common, 'samsara', 'locks', name), { force: true });
    }
  };
  const writeLock = (name, record) => {
    const dirPath = path.join(common, 'samsara', 'locks');
    mkdirSync(dirPath, { recursive: true });
    writeFileSync(path.join(dirPath, name), typeof record === 'string' ? record : JSON.stringify(record));
  };
  const writeSchedule = (base, entries) => {
    const dirPath = path.join(common, 'samsara', 'scheduler');
    mkdirSync(dirPath, { recursive: true });
    const repositoryId = createHash('sha256').update(common).digest('hex').slice(0, 16);
    writeFileSync(path.join(dirPath, `${createHash('sha256').update(base).digest('hex').slice(0, 16)}.json`),
      JSON.stringify({ schemaVersion: 1, repositoryId, baseBranch: base, entries }));
  };
  const calls = () => (existsSync(path.join(dir, 'calls.log')) ? readFileSync(path.join(dir, 'calls.log'), 'utf8') : '');
  return { dir, repo, common, env, g, sh, start, json, interruptWorktree, writeLock, writeSchedule, calls };
}

/** 끝난 프로세스의 PID. 그 PID 를 기록한 lock 은 소유자가 죽은 lock 이다. */
function deadPid() {
  return Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
}

function lockRecord(id, pid, extra = {}) {
  return {
    version: 2, scope: 'issue', id: String(id), operation: 'test', pid, thread: 0, host: os.hostname(),
    startToken: 'gone', acquiredAt: new Date(Date.now() - 60_000).toISOString(), token: `token-${id}`, ...extra,
  };
}

/** 이 테스트가 띄운 자식이 issue lock 을 쥔 채 기다린다. 정리는 그 자식의 PID 로만 한다. */
async function holdIssueLock(t, f, id) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withLocks } from ${JSON.stringify(LOCK_MODULE)};
    withLocks([{ scope: 'issue', id: ${id} }], () => {
      process.stdout.write('held\\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
    }, { cwd: ${JSON.stringify(f.repo)}, operation: 'test holder' });
  `], { cwd: f.repo, env: f.env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}

test('중단된 워크트리 생성을 operations·doctor 가 복구 명령과 함께 보여 주고, 안내대로 하면 끝난다', (t) => {
  const f = fixture(t);
  f.interruptWorktree();

  const ops = f.json(['operations']);
  assert.equal(ops.operations.length, 1);
  const [op] = ops.operations;
  assert.equal(op.operationType, 'worktree-create');
  assert.equal(op.issueId, 129);
  assert.equal(op.status, 'running');
  assert.equal(op.active, false);
  assert.equal(op.recovery.classification, 'partially-executed');
  assert.equal(op.recovery.action, 'attach-worktree');
  assert.match(op.suggestedAction, /issue-start\.mjs worktree 129 --branch fix\/129-herdr-tab --path \S+repo-issue-129 --dry-run/);
  assert.match(op.suggestedAction, new RegExp(`--recover.*--dismiss ${op.operationId}`));

  const human = f.start(['operations']);
  assert.equal(human.code, 0);
  assert.match(human.out, /중단됨\s+worktree-create #129/);
  assert.match(human.out, /복구: .*--dry-run/);

  const doctor = f.json(['doctor', '--offline']);
  assert.equal(doctor.ok, false);
  const found = doctor.findings.find((x) => x.code === 'RECOVERY_REQUIRED');
  assert.equal(found.operationId, op.operationId);
  assert.equal(found.recoveryRequired, true);
  assert.equal(found.suggestedAction, op.suggestedAction);
  assert.match(f.start(['doctor', '--offline']).out, /✗ RECOVERY_REQUIRED .*worktree-create #129[\s\S]*조치: .*--dry-run/);

  const command = op.suggestedAction.split(' 로 분류를')[0].split(' ').slice(2);
  const dry = f.start(command);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /RECOVERY=\S+ partially-executed/);
  const resumed = f.start([...command.filter((arg) => arg !== '--dry-run'), '--recover', '--no-status']);
  assert.equal(resumed.code, 0, resumed.err);
  assert.deepEqual(f.json(['operations']).operations, []);
  assert.equal(f.json(['worktrees']).worktrees.find((wt) => wt.issueId === 129).branch, 'fix/129-herdr-tab');
});

test('살아 있는 소유자의 lock 과 회수 가능한 lock, 확인할 수 없는 lock 을 구분한다', async (t) => {
  const f = fixture(t);
  const holder = await holdIssueLock(t, f, 901);
  f.writeLock('issue-902.lock', lockRecord(902, deadPid()));
  f.writeLock('issue-903.lock', lockRecord(903, 1, { host: 'other-host' }));

  const { locks } = f.json(['locks']);
  const byId = Object.fromEntries(locks.map((l) => [l.id, l]));
  assert.deepEqual([byId['901'].ownerState, byId['901'].reclaimable, byId['901'].pid], ['alive', false, holder.pid]);
  const deadState = process.platform === 'linux' ? 'dead' : 'unknown';
  assert.deepEqual([byId['902'].ownerState, byId['902'].reclaimable], [deadState, deadState === 'dead']);
  assert.deepEqual([byId['903'].ownerState, byId['903'].reclaimable], ['unknown', false]);

  const human = f.start(['locks']).out.split('\n');
  assert.match(human.find((l) => l.includes('issue-901.lock')), /^살아 있음 /);
  assert.match(human.find((l) => l.includes('issue-902.lock')), deadState === 'dead' ? /^회수 가능 / : /^확인 불가 /);
  assert.match(human.find((l) => l.includes('issue-903.lock')), /^확인 불가 /);

  const codes = Object.fromEntries(f.json(['doctor', '--offline']).findings
    .filter((x) => x.code.startsWith('LOCK')).map((x) => [x.message.match(/issue-(\d+)\.lock/)[1], x]));
  assert.deepEqual([codes['901'].code, codes['901'].severity], ['LOCK_HELD', 'info']);
  assert.deepEqual([codes['902'].code, codes['902'].severity, codes['902'].retryable], deadState === 'dead' ? ['LOCK_STALE', 'warn', true] : ['LOCK_OWNER_UNKNOWN', 'error', false]);
  assert.deepEqual([codes['903'].code, codes['903'].severity], ['LOCK_OWNER_UNKNOWN', 'error']);

  holder.kill('SIGKILL');
  await new Promise((resolve) => holder.once('exit', resolve));
  const after = f.json(['locks']).locks.find((l) => l.id === '901');
  assert.deepEqual([after.ownerState, after.reclaimable], [deadState, deadState === 'dead']);
});

test('lock 조회는 누락된 디렉터리를 만들지 않고 symlink 된 lock 디렉터리나 파일을 거부한다',
  { skip: process.platform === 'win32' }, (t) => {
    const f = fixture(t);
    const repository = path.join(f.common, 'samsara');
    const user = path.join(f.env.HOME, '.issue', 'locks');
    assert.deepEqual(f.json(['locks']).locks, []);
    assert.equal(existsSync(repository), false);
    assert.equal(existsSync(user), false);

    const target = path.join(f.dir, 'elsewhere');
    mkdirSync(path.join(target, 'locks'), { recursive: true });
    const record = JSON.stringify(lockRecord(902, process.pid));
    const file = path.join(target, 'locks', 'issue-902.lock');
    writeFileSync(file, record);

    const rejectLink = (link, destination) => {
      symlinkSync(destination, link);
      const result = f.start(['locks', '--json']);
      assert.equal(result.code, 1);
      const { error } = JSON.parse(result.out);
      assert.equal(error.code, 'LOCK_UNSAFE_PATH');
      assert.ok(error.message.includes(link));
      assert.equal(lstatSync(link).isSymbolicLink(), true);
      assert.equal(readFileSync(file, 'utf8'), record);
      rmSync(link);
    };
    rejectLink(repository, target);
    mkdirSync(repository);
    rejectLink(path.join(repository, 'locks'), path.join(target, 'locks'));
    rejectLink(user, path.join(target, 'locks'));
    mkdirSync(path.join(repository, 'locks'));
    rejectLink(path.join(repository, 'locks', 'issue-902.lock'), file);
  });

test('~/.issue 가 링크 루프면 operations·locks 는 LOCK_UNSAFE_PATH 한 줄로 끝나고 doctor 는 [error] 진단과 조치를 낸다',
  { skip: process.platform === 'win32' }, (t) => {
    const f = fixture(t);
    const dotIssue = path.join(f.env.HOME, '.issue');
    rmSync(dotIssue, { recursive: true });
    symlinkSync(dotIssue, dotIssue);
    for (const command of ['operations', 'locks']) {
      const r = f.start([command]);
      assert.equal(r.code, 1, command);
      assert.equal(r.err, `✗ LOCK_UNSAFE_PATH: global-user-settings (${path.join(dotIssue, 'locks')}): lock 경로가 링크 루프다 — 루프를 만드는 symlink 를 지운 뒤 다시 실행한다\n`, command);
    }
    const doctor = f.start(['doctor', '--offline']);
    assert.equal(doctor.code, 0);
    assert.doesNotMatch(doctor.out + doctor.err, /ELOOP|lstat/);
    assert.match(doctor.out, /^\[error\] locks: /m);
    assert.match(doctor.out, /^✗ LOCK_UNSAFE_PATH  .*\.issue\/locks.*\n {4}조치: \S/m);
    assert.match(doctor.out, /^✗ SETTINGS_SYMLINK_LOOP  /m);
  });

test('저장소 .git/samsara 가 링크 루프면 doctor 는 ELOOP 대신 journal·locks 를 [error] 진단과 조치로 내고 exit 0 이다',
  { skip: process.platform === 'win32' }, (t) => {
    const f = fixture(t);
    const samsara = path.join(f.common, 'samsara');
    rmSync(samsara, { recursive: true, force: true });
    symlinkSync(samsara, samsara);
    const text = f.start(['doctor', '--offline']);
    assert.equal(text.code, 0, text.err);
    assert.doesNotMatch(text.out + text.err, /ELOOP|lstat/);
    assert.match(text.out, /^\[error\] journal: /m);
    assert.match(text.out, /^\[error\] locks: /m);
    assert.match(text.out, /^✗ JOURNAL_UNSAFE_PATH  .*\n {4}조치: \S/m);
    assert.match(text.out, /^✗ LOCK_UNSAFE_PATH  .*\(lock 경로가 링크 루프다\).*\n {4}조치: \S/m);
    const json = f.start(['doctor', '--offline', '--json']);
    assert.equal(json.code, 0, json.err);
    const doctor = JSON.parse(json.out);
    assert.equal(doctor.error, undefined);
    assert.equal(doctor.ok, false);
    assert.ok(doctor.findings.some((x) => x.code === 'JOURNAL_UNSAFE_PATH'));
  });

test('~/.issue 가 파일이면 operations·locks 는 사유와 조치가 있는 LOCK_UNSAFE_PATH 한 줄이고 doctor 는 [error] 로 진단한다',
  { skip: process.platform === 'win32' }, (t) => {
    const f = fixture(t);
    const dotIssue = path.join(f.env.HOME, '.issue');
    rmSync(dotIssue, { recursive: true });
    writeFileSync(dotIssue, 'hi');
    for (const command of ['operations', 'locks']) {
      const r = f.start([command]);
      assert.equal(r.code, 1, command);
      assert.equal(r.err, `✗ LOCK_UNSAFE_PATH: global-user-settings (${dotIssue}): 디렉터리가 아닌 파일이다 — 그 파일을 옮기거나 지운 뒤 다시 실행한다\n`, command);
    }
    const json = f.start(['operations', '--json']);
    assert.equal(JSON.parse(json.out).error.suggestedAction, '그 파일을 옮기거나 지운 뒤 다시 실행한다');
    const doctor = f.start(['doctor', '--offline']);
    assert.equal(doctor.code, 0, doctor.err);
    assert.doesNotMatch(doctor.out + doctor.err, /ENOTDIR|lstat/);
    assert.match(doctor.out, /^\[error\] locks: /m);
    assert.match(doctor.out, /^✗ LOCK_UNSAFE_PATH  .*\(디렉터리가 아닌 파일이다\)\n {4}조치: \S/m);
  });

test('~/.issue 나 ~/.issue/locks 에 쓸 수 없으면 doctor 만 [error] 로 진단하고 조회 명령은 그대로 읽는다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, (t) => {
    const f = fixture(t);
    const dotIssue = path.join(f.env.HOME, '.issue');
    const locks = path.join(dotIssue, 'locks');
    mkdirSync(locks, { recursive: true });
    for (const target of [locks, dotIssue]) {
      if (target === dotIssue) rmSync(locks, { recursive: true });
      chmodSync(target, 0o500);
      try {
        const doctor = f.json(['doctor', '--offline']);
        assert.equal(doctor.checks.find((c) => c.name === 'locks').status, 'error', target);
        const [unsafe] = doctor.findings.filter((x) => x.code === 'LOCK_UNSAFE_PATH');
        assert.ok(unsafe.message.includes(`${target} (권한이 없어 lock 을 만들거나 읽을 수 없다)`), unsafe.message);
        assert.equal(unsafe.suggestedAction, '폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다');
        assert.equal(f.start(['locks']).code, 0, target);
      } finally {
        chmodSync(target, 0o700);
      }
    }
  });

test('~/.issue 가 대상 없는 symlink 거나 lock·Journal 폴더를 읽을 수 없어도 Node 원문 없이 doctor 는 [error] 진단과 exit 0 이다',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX 비 root 전용' }, (t) => {
    const f = fixture(t);
    const dotIssue = path.join(f.env.HOME, '.issue');
    const real = path.join(f.dir, 'real-issue');
    renameSync(dotIssue, real);
    symlinkSync(path.join(f.dir, 'missing-issue'), dotIssue);
    let doctor = f.start(['doctor', '--offline']);
    assert.equal(doctor.code, 0, doctor.err);
    assert.match(doctor.out, /^✗ LOCK_UNSAFE_PATH  .*\(대상이 없는 symlink 다\)\n {4}조치: \S/m);
    rmSync(dotIssue);
    renameSync(real, dotIssue);

    const locks = path.join(dotIssue, 'locks');
    mkdirSync(locks, { recursive: true });
    chmodSync(locks, 0o300);
    try {
      const r = f.start(['locks']);
      assert.equal(r.code, 1);
      assert.equal(r.err, `✗ LOCK_UNSAFE_PATH: global-user-settings (${locks}): 권한이 없어 lock 을 만들거나 읽을 수 없다 — 폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다\n`);
      doctor = f.start(['doctor', '--offline']);
      assert.equal(doctor.code, 0, doctor.err);
      assert.match(doctor.out, /^\[error\] locks: /m);
    } finally {
      chmodSync(locks, 0o700);
    }

    const journal = path.join(f.common, 'samsara', 'journal');
    mkdirSync(journal, { recursive: true });
    chmodSync(journal, 0);
    try {
      doctor = f.start(['doctor', '--offline']);
      assert.equal(doctor.code, 0, doctor.err);
      assert.doesNotMatch(doctor.out + doctor.err, /EACCES|scandir/);
      assert.match(doctor.out, /^\[error\] journal: /m);
      assert.match(doctor.out, /^✗ JOURNAL_PERMISSION_DENIED  Journal 폴더를 쓰거나 읽을 수 없다: 읽을 권한이 없다: .*\n {4}조치: 권한을 되돌린 뒤/m);
      const op = f.start(['operations']);
      assert.equal(op.code, 1);
      assert.equal(op.err, `✗ JOURNAL_PERMISSION_DENIED: 읽을 권한이 없다: ${journal} — 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다\n`);
      assert.equal(JSON.parse(f.start(['operations', '--json']).out).error.suggestedAction, '권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다');
    } finally {
      chmodSync(journal, 0o700);
    }

    chmodSync(journal, 0o500);
    try {
      doctor = f.start(['doctor', '--offline']);
      assert.equal(doctor.code, 0, doctor.err);
      assert.match(doctor.out, /^\[error\] journal: /m);
      assert.match(doctor.out, /^✗ JOURNAL_PERMISSION_DENIED  Journal 폴더를 쓰거나 읽을 수 없다: 읽고 쓸 권한이 없다: /m);
      assert.equal(f.start(['operations']).code, 0, '읽을 수 있으면 조회는 그대로다');
    } finally {
      chmodSync(journal, 0o700);
    }

    rmSync(journal, { recursive: true });
    chmodSync(path.join(f.common, 'samsara'), 0o500);
    try {
      doctor = f.start(['doctor', '--offline']);
      assert.equal(doctor.code, 0, doctor.err);
      assert.match(doctor.out, /^✗ JOURNAL_PERMISSION_DENIED  Journal 폴더를 쓰거나 읽을 수 없다: 쓸 권한이 없다: .*samsara\n/m, 'journal 이 없으면 samsara 에 만들 수 있는지 본다');
    } finally {
      chmodSync(path.join(f.common, 'samsara'), 0o700);
    }
    mkdirSync(journal, { recursive: true });

    const samsara = path.join(f.common, 'samsara');
    chmodSync(samsara, 0);
    try {
      doctor = f.start(['doctor', '--offline', '--json']);
      assert.equal(doctor.code, 0, doctor.err);
      assert.doesNotMatch(doctor.out + doctor.err, /EACCES|lstat/);
      const report = JSON.parse(doctor.out);
      assert.equal(report.checks.find((c) => c.name === 'journal').status, 'error');
      assert.ok(report.findings.some((x) => x.code === 'JOURNAL_PERMISSION_DENIED'));
    } finally {
      chmodSync(samsara, 0o700);
    }

    const lockFile = path.join(samsara, 'locks', 'issue-904.lock');
    f.writeLock('issue-904.lock', lockRecord(904, 1, { host: 'other-host' }));
    chmodSync(lockFile, 0);
    try {
      const r = f.start(['locks']);
      assert.equal(r.code, 1);
      assert.equal(r.err, `✗ LOCK_UNSAFE_PATH: file (${lockFile}): lock 파일을 읽을 권한이 없다 — 그 lock 을 쥔 작업이 없는지 확인한 뒤 권한을 되돌리거나(chmod u+rw) 지운다\n`);
      const report = f.json(['doctor', '--offline']);
      const [unsafe] = report.findings.filter((x) => x.code === 'LOCK_UNSAFE_PATH');
      assert.ok(unsafe.message.startsWith(`읽지 못한 lock 파일: ${lockFile} (lock 파일을 읽을 권한이 없다)`), unsafe.message);
    } finally {
      chmodSync(lockFile, 0o600);
    }
  });

test('읽기 전용 파일 시스템(EROFS)이어도 doctor 는 원문 대신 lock·Journal 을 [error] 진단으로 낸다', { skip: process.platform === 'win32' }, (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.common, 'samsara', 'journal'), { recursive: true });
  const preload = path.join(f.dir, 'erofs.mjs');
  writeFileSync(preload, `import fs from 'node:fs';
const access = fs.accessSync;
fs.accessSync = (file, mode) => {
  if (mode & fs.constants.W_OK) throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
  return access(file, mode);
};
`);
  const doctor = f.start(['doctor', '--offline'], { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  assert.equal(doctor.code, 0, doctor.err);
  assert.doesNotMatch(doctor.out + doctor.err, /EROFS/);
  assert.match(doctor.out, /^✗ LOCK_UNSAFE_PATH  .*\(읽기 전용 파일 시스템이라 lock 을 만들 수 없다\)/m);
  assert.match(doctor.out, /^✗ JOURNAL_PERMISSION_DENIED  Journal 폴더를 쓰거나 읽을 수 없다: 읽기 전용 파일 시스템이다: /m);

  rmSync(path.join(f.common, 'samsara', 'journal'), { recursive: true });
  const fresh = f.start(['doctor', '--offline'], { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  assert.equal(fresh.code, 0, fresh.err);
  assert.match(fresh.out, /^✗ JOURNAL_PERMISSION_DENIED  Journal 폴더를 쓰거나 읽을 수 없다: 읽기 전용 파일 시스템이다: .*samsara\n {4}조치: 쓸 수 있게 다시 마운트/m, 'journal 이 아직 없어도 마운트를 안내한다');
});

test('~/.issue 만 링크 루프여도 doctor 는 저장소 lock 을 계속 읽어 진행 중인 작업을 RECOVERY_REQUIRED 로 보고하지 않는다',
  { skip: process.platform === 'win32' }, async (t) => {
    const f = fixture(t);
    f.interruptWorktree();
    const lockDir = path.join(f.common, 'samsara', 'locks');
    for (const name of readdirSync(lockDir)) rmSync(path.join(lockDir, name));
    await holdIssueLock(t, f, 129);
    const [op] = f.json(['operations']).operations;

    const dotIssue = path.join(f.env.HOME, '.issue');
    rmSync(dotIssue, { recursive: true });
    symlinkSync(dotIssue, dotIssue);
    const doctor = f.json(['doctor', '--offline']);
    assert.equal(doctor.findings.find((x) => x.operationId === op.operationId).code, 'OPERATION_RUNNING');
    assert.equal(doctor.findings.some((x) => x.code === 'RECOVERY_REQUIRED'), false);
    assert.ok(doctor.findings.some((x) => x.code === 'LOCK_HELD' && x.message.includes('issue-129.lock')));
    assert.deepEqual(doctor.findings.filter((x) => x.code === 'LOCK_UNSAFE_PATH').map((x) => x.observedState),
      [{ scope: 'global-user-settings', path: path.join(dotIssue, 'locks') }]);
  });

test('저장소 lock 파일이나 lock 폴더가 symlink 여도 doctor 는 그 경로만 LOCK_UNSAFE_PATH 진단으로 남기고 나머지를 진단한다',
  { skip: process.platform === 'win32' }, (t) => {
    const f = fixture(t);
    const lockDir = path.join(f.common, 'samsara', 'locks');
    mkdirSync(lockDir, { recursive: true });
    const target = path.join(f.dir, 'elsewhere', 'locks');
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, 'issue-902.lock'), JSON.stringify(lockRecord(902, process.pid)));
    f.writeLock('issue-903.lock', lockRecord(903, 1, { host: 'other-host' }));
    const link = path.join(lockDir, 'issue-902.lock');
    symlinkSync(path.join(target, 'issue-902.lock'), link);
    const caveat = '진행 중인 작업도 중단된 것으로 보일 수 있다';

    const fileCase = f.start(['doctor', '--offline', '--json']);
    assert.equal(fileCase.code, 0, fileCase.err);
    const doctor = JSON.parse(fileCase.out);
    const unsafe = doctor.findings.filter((x) => x.code === 'LOCK_UNSAFE_PATH');
    assert.deepEqual(unsafe.map((x) => x.observedState), [{ scope: 'repository', path: link }]);
    assert.ok(unsafe[0].message.startsWith(`symlink 라 읽지 않은 lock 파일: ${link}`) && unsafe[0].message.includes(caveat));
    assert.ok(doctor.findings.some((x) => x.code === 'LOCK_OWNER_UNKNOWN' && x.message.includes('issue-903.lock')));
    assert.match(doctor.checks.find((c) => c.name === 'locks').detail, /^lock 파일 1개, 읽지 못한 lock 경로 1개/);
    assert.deepEqual(doctor.checks.map((c) => c.name), ['node', 'git', 'repository', 'settings', 'journal', 'locks', 'worktrees', 'queue', 'agents', 'tracker']);
    assert.equal(f.start(['locks']).code, 1);

    rmSync(lockDir, { recursive: true });
    symlinkSync(target, lockDir);
    const dirCase = f.start(['doctor', '--offline', '--json']);
    assert.equal(dirCase.code, 0, dirCase.err);
    const dirDoctor = JSON.parse(dirCase.out);
    const dirUnsafe = dirDoctor.findings.filter((x) => x.code === 'LOCK_UNSAFE_PATH');
    assert.deepEqual(dirUnsafe.map((x) => x.observedState), [{ scope: 'repository', path: lockDir }]);
    assert.ok(dirUnsafe[0].message.startsWith(`검사하지 못한 lock 폴더: ${lockDir}`) && dirUnsafe[0].message.includes(caveat));
    assert.equal(dirDoctor.checks.find((c) => c.name === 'locks').status, 'error');
    assert.equal(f.start(['locks']).code, 1);
  });

test('agents, doctor, operations, worktrees 와 생성 복구의 외부 오류에서 토큰을 가린다', (t) => {
  const f = fixture(t);
  const secret = 'fake-observe-test-value';
  const env = { OBSERVE_TEST_TOKEN: secret };
  for (const stream of ['stdout', 'stderr']) {
    const extra = { ...env, HERDR_ERROR_STREAM: stream };
    const agents = f.start(['agents', '--json'], extra);
    assert.equal(agents.code, 0);
    const parsed = JSON.parse(agents.out);
    assert.equal(parsed.available, false);
    assert.equal(parsed.error, 'herdr diagnostic: [REDACTED]');
    assert.deepEqual(parsed.agents, []);
    const doctor = f.start(['doctor', '--offline'], extra);
    assert.equal(doctor.code, 0);
    assert.ok(doctor.out.includes(parsed.error));
    assert.ok(!doctor.out.includes(secret));
  }

  const list = f.start(['worktrees', '--json'], { ...env, FAIL_GIT_OPERATION: 'worktree' });
  assert.equal(list.code, 1);
  const { error } = JSON.parse(list.out);
  assert.equal(error.code, 'INVALID_REPOSITORY');
  assert.match(error.message, /git diagnostic: \[REDACTED\]/);
  const version = f.start(['doctor', '--offline', '--json'], { ...env, FAIL_GIT_OPERATION: '--version' });
  assert.equal(version.code, 0);
  assert.deepEqual(JSON.parse(version.out).checks.find((check) => check.name === 'git'), {
    name: 'git', status: 'error', detail: 'git diagnostic: [REDACTED]',
  });

  f.interruptWorktree();
  const [interrupted] = f.json(['operations']).operations;
  f.g('worktree', 'add', '-q', interrupted.worktreePath, interrupted.branch);
  const failedStatus = { ...env, FAIL_GIT_OPERATION: '--no-optional-locks' };
  const observations = f.start(['operations', '--json'], failedStatus);
  assert.equal(observations.code, 0);
  const [op] = JSON.parse(observations.out).operations;
  assert.equal(op.operationId, interrupted.operationId);
  assert.equal(op.worktreePath, interrupted.worktreePath);
  assert.equal(op.recovery.classification, 'unknown-state');
  assert.match(op.recovery.reasons[0], /git diagnostic: \[REDACTED\]/);

  const request = ['worktree', '129', '--branch', op.branch, '--path', op.worktreePath, '--no-status'];
  for (const [mode, code] of [['--dry-run', 0], ['--recover', 7]]) {
    const recover = f.start([...request, mode], failedStatus);
    assert.equal(recover.code, code);
    assert.match(recover.out, /RECOVERY_HOLD=1/);
    assert.match(recover.err, /git diagnostic: \[REDACTED\]/);
    assert.ok(!recover.err.includes(secret));
  }
});

test('진행 중인 작업은 active 로 보이고 복구 안내를 내지 않는다', async (t) => {
  const f = fixture(t);
  f.interruptWorktree();
  const lockDir = path.join(f.common, 'samsara', 'locks');
  for (const name of readdirSync(lockDir)) rmSync(path.join(lockDir, name));
  await holdIssueLock(t, f, 129);

  const [op] = f.json(['operations']).operations;
  assert.equal(op.active, true);
  assert.equal(op.recovery, null);
  assert.equal(op.suggestedAction, null);
  const doctor = f.json(['doctor', '--offline']);
  assert.equal(doctor.findings.find((x) => x.operationId === op.operationId).code, 'OPERATION_RUNNING');
  assert.equal(doctor.ok, true);
});

/**
 * 문서 블록의 타입 표기와 실제 값을 대조한다. 객체 키는 정확히 같아야 한다.
 * 빈 배열은 통과시키되, 원소를 하나라도 대조한 배열 경로를 seen 에 남겨 문서의 모든 배열 구조가 한 번은 대조됐는지 본다.
 */
function assertShape(actual, spec, where, seen, specPath = '') {
  if (typeof spec === 'string') {
    const kind = actual === null ? 'null' : Array.isArray(actual) ? 'array' : typeof actual;
    assert.ok(spec.split('|').includes(kind), `${where}: ${kind} 는 문서의 ${spec} 가 아니다`);
    return;
  }
  if (Array.isArray(spec)) {
    assert.ok(Array.isArray(actual), `${where}: 배열이 아니다`);
    if (actual.length > 0) seen.add(specPath);
    actual.forEach((item, i) => assertShape(item, spec[0], `${where}[${i}]`, seen, `${specPath}[]`));
    return;
  }
  assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${where}: 객체가 아니다`);
  const keys = Object.keys(spec).map((k) => k.replace(/\?$/, ''));
  assert.deepEqual(Object.keys(actual).sort(), [...keys].sort(), `${where}: 키가 문서와 다르다`);
  for (const [rawKey, inner] of Object.entries(spec)) {
    const key = rawKey.replace(/\?$/, '');
    if (rawKey.endsWith('?') && actual[key] === null) continue;
    assertShape(actual[key], inner, `${where}.${key}`, seen, `${specPath}.${key}`);
  }
}

function arrayPaths(spec, specPath = '') {
  if (typeof spec === 'string') return [];
  if (Array.isArray(spec)) return [specPath, ...arrayPaths(spec[0], `${specPath}[]`)];
  return Object.entries(spec).flatMap(([k, v]) => arrayPaths(v, `${specPath}.${k.replace(/\?$/, '')}`));
}

function documentedShapes() {
  const text = readFileSync(DOC, 'utf8');
  return Object.fromEntries([...text.matchAll(/```json observe:(\w+)\n([\s\S]*?)```/g)].map(([, name, body]) => [name, JSON.parse(body)]));
}

test('각 명령의 --json 출력이 references/observe.md 의 구조와 같다', async (t) => {
  const f = fixture(t, {
    openIssues: [{ number: 7, title: 'x', labels: [{ name: 'status:close' }] }],
  });
  f.interruptWorktree();
  mkdirSync(path.join(f.dir, 'issues'), { recursive: true });
  writeFileSync(path.join(f.dir, 'issues', '130.json'), JSON.stringify({
    number: 130, title: 'other', state: 'OPEN', labels: [], body: '본문\n', url: 'https://github.com/o/r/issues/130',
  }));
  assert.equal(f.start(['worktree', '130', '--slug', 'other', '--no-status']).code, 0);
  await holdIssueLock(t, f, 901);
  writeFileSync(path.join(f.dir, 'agents.json'), JSON.stringify({ result: { agents: [
    { name: 'issue-130', pane_id: 'w1:p1', tab_id: 'w1:t1', agent_status: 'working', cwd: f.repo, foreground_cwd: f.repo },
  ] } }));
  f.writeSchedule('main', { 5: {
    prNumber: 5, issueId: 129, branch: 'fix/129-herdr-tab', status: 'waiting', claimed: false, verdict: 'HOLD',
    reasons: ['CI 대기'], holdReason: null, retryCount: 0, lastError: null, settledOperations: [], history: [{ status: 'waiting', at: '2026-12-01T00:00:00Z' }],
  } });
  writeFileSync(path.join(f.common, 'samsara', 'scheduler', 'broken.json'), '{');
  writeFileSync(path.join(f.common, 'samsara', 'journal', 'zz-broken.json'), '{');

  const shapes = documentedShapes();
  assert.deepEqual(Object.keys(shapes).sort(), ['agents', 'doctor', 'error', 'locks', 'operations', 'overview', 'progress', 'queue', 'worktrees']);
  for (const command of ['operations', 'worktrees', 'locks', 'queue', 'agents', 'doctor']) {
    const out = f.json([command]);
    assert.equal(out.schema, 'samsara-observe/v1');
    assert.equal(out.command, command);
    const seen = new Set();
    assertShape(out, shapes[command], command, seen);
    assert.deepEqual(arrayPaths(shapes[command]).filter((p) => !seen.has(p)), [], `${command}: 원소로 대조하지 못한 배열`);
  }
  const bad = f.start(['locks', '--bogus', '--json']);
  assert.equal(bad.code, 2);
  assertShape(JSON.parse(bad.out), shapes.error, 'error', new Set());
  assert.equal(JSON.parse(bad.out).error.code, 'INVALID_REQUEST');
  const outside = f.sh(f.dir, process.execPath, [SCRIPT, 'doctor', '--json']);
  assert.equal(outside.code, 1);
  assertShape(JSON.parse(outside.out), shapes.error, 'error', new Set());
  assert.equal(JSON.parse(outside.out).error.code, 'INVALID_REPOSITORY');
});

test('조회 전후로 저장소·index·Journal·lock·scheduler 가 그대로다', async (t) => {
  const f = fixture(t, { openIssues: [] });
  f.interruptWorktree();
  await holdIssueLock(t, f, 901);
  f.writeLock('issue-902.lock', lockRecord(902, deadPid()));
  f.writeLock('issue-902.lock.reclaim-token-902', lockRecord(902, deadPid(), { token: 'claimant' }));
  f.writeSchedule('main', {});
  writeFileSync(path.join(f.repo, 'a.txt'), 'changed\n');

  const snapshot = () => {
    const files = [];
    const walk = (p) => {
      if (!existsSync(p)) return;
      for (const name of readdirSync(p).sort()) {
        const file = path.join(p, name);
        const st = lstatSync(file);
        if (st.isDirectory()) walk(file);
        else files.push(`${path.relative(f.common, file)} ${st.mtimeMs} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`);
      }
    };
    walk(path.join(f.common, 'samsara'));
    walk(path.join(f.dir, 'home', '.issue'));
    const index = lstatSync(path.join(f.common, 'index'));
    return [...files, `index ${index.mtimeMs} ${createHash('sha256').update(readFileSync(path.join(f.common, 'index'))).digest('hex')}`,
      f.g('--no-optional-locks', 'status', '--porcelain', '--ignored'), f.g('worktree', 'list', '--porcelain'), f.g('for-each-ref')].join('\n');
  };
  seedBundle(f);
  const before = snapshot();
  for (const command of ['operations', 'worktrees', 'locks', 'queue', 'agents', 'doctor']) {
    assert.equal(f.start([command]).code, 0);
    f.json([command]);
  }
  for (const args of [OVERVIEW_ARGS, [...OVERVIEW_ARGS, '--mermaid'], [...OVERVIEW_ARGS, '--offline']]) {
    assert.equal(f.start(args).code, 0);
    f.json(args);
  }
  assert.equal(snapshot(), before);
});

test('doctor 는 열린 이슈의 status:close 라벨을 잡고, 트래커 조회 실패는 확인 못 함으로 낸다', (t) => {
  const f = fixture(t, { openIssues: [
    { number: 7, title: 'half closed', labels: [{ name: 'status:close' }] },
    { number: 8, title: 'normal', labels: [{ name: 'status:review' }] },
  ] });
  const mismatch = f.json(['doctor']).findings.filter((x) => x.code === 'LABEL_STATE_MISMATCH');
  assert.equal(mismatch.length, 1);
  assert.match(mismatch[0].message, /#7/);
  assert.match(mismatch[0].suggestedAction, /close --issue 7/);
  assert.equal((f.calls().match(/^gh issue list/gm) ?? []).length, 1);

  rmSync(path.join(f.dir, 'open-issues.json'));
  const down = f.json(['doctor']);
  assert.equal(down.checks.find((c) => c.name === 'tracker').status, 'unknown');
  assert.equal(down.findings.find((x) => x.code === 'REMOTE_STATE_UNKNOWN').severity, 'warn');
  assert.equal(down.ok, true);

  const before = (f.calls().match(/^gh /gm) ?? []).length;
  assert.equal(f.json(['doctor', '--offline']).checks.find((c) => c.name === 'tracker').status, 'skipped');
  assert.equal((f.calls().match(/^gh /gm) ?? []).length, before);
});

test('scheduler 의 복구 대기·상한 초과·읽을 수 없는 파일을 queue·doctor 가 보여 준다', (t) => {
  const f = fixture(t);
  const entry = (prNumber, status, extra = {}) => ({
    prNumber, issueId: prNumber * 10, branch: `fix/${prNumber * 10}-x`, status, claimed: false, verdict: 'MERGE', reasons: [],
    holdReason: null, retryCount: 0, lastError: null, settledOperations: [], history: [{ status, at: '2026-12-01T00:00:00Z' }], ...extra,
  });
  const diagnostic = 'git error: Bearer fake-observe-test-value';
  f.writeSchedule('main', {
    3: entry(3, 'recovery-required', { lastError: 'MERGE_NOT_OBSERVED' }),
    4: entry(4, 'failed', { retryCount: 4, lastError: diagnostic, reasons: [diagnostic], holdReason: diagnostic }),
  });
  writeFileSync(path.join(f.common, 'samsara', 'scheduler', 'broken.json'), 'not json');

  const queue = f.json(['queue']);
  const entries = queue.queues[0].entries;
  assert.deepEqual(entries.map((e) => [e.prNumber, e.status]), [[3, 'recovery-required'], [4, 'failed']]);
  assert.equal(entries[0].lastError, 'MERGE_NOT_OBSERVED');
  assert.equal(entries[1].lastError, 'git error: [REDACTED]');
  assert.deepEqual(entries[1].reasons, ['git error: [REDACTED]']);
  assert.equal(entries[1].holdReason, 'git error: [REDACTED]');
  assert.deepEqual(queue.unreadable, [{ file: 'broken.json', error: 'SCHEDULER_CORRUPT' }]);
  const findings = f.json(['doctor', '--offline']).findings;
  assert.match(findings.find((x) => x.code === 'RECOVERY_REQUIRED').suggestedAction, /issue-merge\.mjs schedule --base main/);
  const failed = findings.find((x) => x.code === 'SCHEDULER_FAILED');
  assert.equal(failed.severity, 'warn');
  assert.match(failed.message, /git error: \[REDACTED\]/);
  assert.equal(findings.find((x) => x.code === 'SCHEDULER_CORRUPT').severity, 'error');
});

test('중단된 정리에서 워크트리가 사라져도 브랜치를 포함한 복구 명령을 안내한다', async (t) => {
  const f = fixture(t);
  const wt = path.join(f.dir, 'removed worktree');
  const branch = 'fix/129-cleanup';
  const journal = await import('./issue-journal.mjs');
  let op = journal.beginOperation({
    cwd: f.repo, operationType: 'worktree-cleanup', idempotencyKey: `worktree-cleanup:${wt}`,
    issueId: 129, branch, worktreePath: wt,
  });
  op = journal.transition(op, 'prepared', { expectedHeadSha: f.g('rev-parse', 'HEAD') });
  journal.transition(op, 'running');
  const [pending] = f.json(['operations']).operations;
  assert.equal(pending.operationId, op.operationId);
  assert.ok(pending.suggestedAction.includes(`cleanup --worktree '${wt}' --branch ${branch} --recover`));
});

test('agents 는 이슈·워크트리 대응을 보여 주고 --for 는 같은 이슈·같은 역할만 겹친다고 본다', (t) => {
  const f = fixture(t);
  assert.equal(f.start(['worktree', '129', '--slug', 'herdr-tab', '--no-status']).code, 0);
  const wt = f.json(['worktrees']).worktrees.find((w) => w.issueId === 129).path;
  writeFileSync(path.join(f.dir, 'agents.json'), JSON.stringify({ result: { agents: [
    { name: 'orch-0400', pane_id: 'p0', agent_status: 'working', cwd: f.repo },
    { name: 'helper', pane_id: 'p1', agent_status: 'idle', cwd: f.repo, foreground_cwd: path.join(wt, 'sub') },
    { name: 'merge-129-130', pane_id: 'p2', agent_status: 'working', cwd: f.repo },
    { name: 'issue-131', pane_id: 'p3', agent_status: 'blocked', cwd: f.repo },
    { name: 'issue-129', pane_id: 'p9', agent_status: 'working', cwd: '/other-repo', foreground_cwd: '/other-repo' },
  ] } }));

  const listed = f.json(['agents']).agents;
  assert.equal(listed.some((a) => a.paneId === 'p9'), false, '다른 저장소의 issue-129 는 이 저장소의 agent 가 아니다');
  const all = Object.fromEntries(listed.map((a) => [a.name, a]));
  assert.deepEqual([all.helper.role, all.helper.issueIds, all.helper.worktreePath], ['other', [129], wt]);
  assert.deepEqual([all['merge-129-130'].role, all['merge-129-130'].issueIds], ['merge', [129, 130]]);
  assert.deepEqual(all['orch-0400'].issueIds, []);
  assert.deepEqual(f.json(['worktrees']).worktrees.find((w) => w.issueId === 129).agents.sort(), ['helper', 'merge-129-130']);
  assert.deepEqual(f.json(['agents', '--issue', '129']).agents.map((a) => a.name).sort(), ['helper', 'merge-129-130']);

  const conflicts = (name) => f.json(['agents', '--for', name]).agents.map((a) => a.name).sort();
  assert.deepEqual(conflicts('issue-129'), ['helper', 'issue-129'], 'herdr 이름은 서버 전체에서 하나라 다른 저장소의 같은 이름도 겹친다');
  assert.deepEqual(conflicts('issue-131'), ['issue-131']);
  assert.deepEqual(conflicts('issue-132'), []);
  assert.deepEqual(conflicts('merge-130-140'), ['merge-129-130']);
  assert.deepEqual(conflicts('merge-131'), []);

  writeFileSync(path.join(f.dir, 'agents.json'), JSON.stringify({ result: { agents: [
    { name: 'issue-129', pane_id: 'p1', agent_status: 'working', cwd: f.repo },
    { name: null, pane_id: 'p2', agent_status: 'idle', cwd: wt },
  ] } }));
  assert.deepEqual(f.json(['worktrees']).worktrees.find((w) => w.issueId === 129).agents, ['issue-129', 'p2']);
  const dup = f.json(['doctor', '--offline']).findings.find((x) => x.code === 'OWNERSHIP_MISMATCH');
  assert.deepEqual(dup.observedState, { issueId: 129, agents: ['issue-129', 'p2'] });

  writeFileSync(path.join(f.dir, 'herdr-down'), '');
  const down = f.json(['agents', '--for', 'issue-129']);
  assert.deepEqual([down.available, down.agents], [false, []]);
});

test('이슈를 모르는 작업은 워크트리 lock 을 쥔 프로세스가 살아 있으면 진행 중이다', async (t) => {
  const f = fixture(t);
  const wt = path.join(f.dir, 'some-worktree');
  mkdirSync(path.join(f.common, 'samsara', 'journal'), { recursive: true });
  const journal = await import(fileURLToPath(new URL('./issue-journal.mjs', import.meta.url)));
  let op = journal.beginOperation({ cwd: f.repo, operationType: 'worktree-cleanup', idempotencyKey: `worktree-cleanup:${wt}`, issueId: null, worktreePath: wt });
  op = journal.transition(op, 'prepared');
  journal.transition(op, 'running');
  assert.equal(f.json(['operations']).operations[0].active, false);

  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withLocks } from ${JSON.stringify(LOCK_MODULE)};
    withLocks([{ scope: 'worktree', id: ${JSON.stringify(wt)} }], () => {
      process.stdout.write('held\\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
    }, { cwd: ${JSON.stringify(f.repo)}, operation: 'test holder' });
  `], { cwd: f.repo, env: f.env, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const [running] = f.json(['operations']).operations;
  assert.deepEqual([running.active, running.suggestedAction], [true, null]);
});

test('lock 을 기다리는 대기자의 pending 기록은 사용 중인 lock 이 아니라 대기로 보인다', async (t) => {
  const f = fixture(t);
  const holder = await holdIssueLock(t, f, 905);
  const waiter = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withLocks } from ${JSON.stringify(LOCK_MODULE)};
    withLocks([{ scope: 'issue', id: 905 }], () => {}, { cwd: ${JSON.stringify(f.repo)}, operation: 'test waiter', timeoutMs: 120000 });
  `], { cwd: f.repo, env: f.env, stdio: 'ignore' });
  t.after(() => { if (waiter.exitCode === null) waiter.kill('SIGKILL'); });
  const lockDir = path.join(f.common, 'samsara', 'locks');
  for (let i = 0; i < 200 && !readdirSync(lockDir).some((n) => n.endsWith('.tmp')); i += 1) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  f.writeLock('issue-906.lock.dead-waiter.tmp', lockRecord(906, deadPid()));
  f.writeLock('issue-907.lock.half-written.tmp', '{"version":2,');

  const locks = f.json(['locks']).locks;
  const waiting = locks.find((l) => l.kind === 'pending' && l.id === '905');
  assert.deepEqual([waiting.ownerState, waiting.reclaimable, waiting.pid], ['alive', false, waiter.pid]);
  const human = f.start(['locks']).out.split('\n');
  assert.match(human.find((l) => l.includes('issue-905.lock') && l.includes('pending')), /^대기 중 /);
  assert.match(human.find((l) => l.includes('issue-905.lock') && /\slock\s/.test(l)), /^살아 있음 /);
  assert.match(human.find((l) => l.includes('issue-906')), process.platform === 'linux' ? /^회수 가능 / : /^대기 중 /);
  assert.match(human.find((l) => l.includes('issue-907')), /^대기 중 /);

  const doctor = f.json(['doctor', '--offline']);
  const about = (file) => doctor.findings.filter((x) => x.observedState?.path?.endsWith(file)).map((x) => [x.code, x.severity]);
  assert.deepEqual(about('issue-905.lock'), [['LOCK_HELD', 'info']]);
  assert.deepEqual(about(path.basename(locks.find((l) => l === waiting).path)), [['LOCK_WAITING', 'info']]);
  assert.deepEqual(about('issue-906.lock.dead-waiter.tmp'), process.platform === 'linux' ? [['LOCK_STALE', 'warn']] : [['LOCK_WAITING', 'info']]);
  assert.deepEqual(about('issue-907.lock.half-written.tmp'), [['LOCK_WAITING', 'info']]);
  assert.equal(doctor.checks.find((c) => c.name === 'locks').status, process.platform === 'linux' ? 'warn' : 'ok');
  assert.equal(doctor.findings.some((x) => x.code === 'LOCK_OWNER_UNKNOWN'), false);

  holder.kill('SIGKILL');
  if (process.platform !== 'linux') {
    await new Promise((resolve) => holder.once('exit', resolve));
    rmSync(path.join(lockDir, 'issue-905.lock'));
  }
  await new Promise((resolve) => waiter.once('exit', resolve));
  assert.equal(f.json(['locks']).locks.some((l) => l.kind === 'pending' && l.id === '905'), false);
});

/**
 * overview 용 이슈 묶음. #12 ← #11 ← #10(끝남), #12 ← #13(조회 실패), #20 ↔ #21 순환, #20 ← #22(없음)·#23(PR), #129 는 선행 없음.
 * #12 는 워크트리·agent·review(high 1건)·scheduler HOLD, #11 은 열린 PR(CI 실패)·주 체크아웃 증거·dispatch 된 scheduler 항목을 가진다.
 */
function seedBundle(f) {
  const issues = path.join(f.dir, 'issues');
  mkdirSync(issues, { recursive: true });
  const issue = (number, { state = 'OPEN', preds = [], labels = [], pull = false } = {}) => writeFileSync(path.join(issues, `${number}.json`), JSON.stringify({
    number, title: `issue ${number}`, state, labels: labels.map((name) => ({ name })),
    body: preds.length ? `## 선행 이슈\n\n${preds.map((p) => `- [ ] #${p}`).join('\n')}\n` : '본문\n',
    url: `https://github.com/o/r/${pull ? 'pull' : 'issues'}/${number}`,
  }));
  issue(10, { state: 'CLOSED', labels: ['status:close'] });
  issue(11, { preds: [10], labels: ['status:review'] });
  issue(12, { preds: [11, 13], labels: ['status:in-process'] });
  issue(20, { preds: [21, 22, 23] });
  issue(21, { preds: [20] });
  issue(23, { pull: true });
  issue(129);
  writeFileSync(path.join(issues, '22.missing'), '');

  assert.equal(f.start(['worktree', '12', '--slug', 'bundle', '--no-status', '--allow-pending-predecessors']).code, 0);
  const wt = f.g('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
    .find((p) => p.endsWith('-12'));
  const evidence = path.join(wt, '.issue', '12', 'evidence');
  mkdirSync(path.join(evidence, 'before'), { recursive: true });
  writeFileSync(path.join(evidence, 'before', 'repro.txt'), 'x\n');
  writeFileSync(path.join(evidence, 'comment.md'), '# report\n');
  writeFileSync(path.join(evidence, 'review.json'), JSON.stringify({
    schemaVersion: 1, issue: 12, status: 'reviewed', reviewedSha: 'a'.repeat(40),
    findings: [{ severity: 'high', content: 'x' }, { severity: 'low', content: 'y' }],
  }));
  mkdirSync(path.join(f.repo, '.issue', '11', 'evidence', 'after'), { recursive: true });
  writeFileSync(path.join(f.repo, '.issue', '11', 'evidence', 'after', 'tests.txt'), 'ok\n');

  writeFileSync(path.join(f.dir, 'pulls.json'), JSON.stringify([
    { number: 39, state: 'MERGED', url: 'https://github.com/o/r/pull/39', isDraft: false, headRefName: 'feat/11-first', statusCheckRollup: [] },
    { number: 40, state: 'OPEN', url: 'https://github.com/o/r/pull/40', isDraft: false, headRefName: 'feat/11-thing',
      statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'COMPLETED', conclusion: 'FAILURE' }] },
    { number: 41, state: 'MERGED', url: 'https://github.com/o/r/pull/41', isDraft: false, headRefName: 'feat/10-base', statusCheckRollup: [] },
  ]));
  writeFileSync(path.join(f.dir, 'agents.json'), JSON.stringify({ result: { agents: [
    { name: 'issue-12', pane_id: 'w1:p1', tab_id: 'w1:t1', agent_status: 'working', cwd: wt, foreground_cwd: wt },
  ] } }));
  const at = (minutes) => new Date(Date.parse('2026-12-01T00:00:00Z') + minutes * 60_000).toISOString();
  f.writeSchedule('main', {
    40: {
      prNumber: 40, issueId: 11, branch: 'feat/11-thing', status: 'analyzing', claimed: true, verdict: 'MERGE', reasons: [],
      holdReason: null, retryCount: 0, lastError: null,
      settledOperations: [], history: [
        { status: 'discovered', at: at(0), reason: null }, { status: 'waiting', at: at(1), reason: 'CI 대기 / 리뷰 대기' },
        { status: 'ready', at: at(5), reason: null }, { status: 'analyzing', at: at(10), reason: null },
      ],
    },
    42: {
      prNumber: 42, issueId: 12, branch: 'feat/12-bundle', status: 'waiting', claimed: false, verdict: 'HOLD', reasons: ['CI 대기'],
      holdReason: null, retryCount: 0, lastError: null, settledOperations: [], history: [{ status: 'waiting', at: at(2), reason: 'CI 대기' }],
    },
  });
  return { wt };
}

const OVERVIEW_ARGS = ['overview', '12', '#20', '129'];

test('overview 는 선행 관계가 있는 묶음의 의존 그래프와 이슈별 상태를 함께 낸다', (t) => {
  const f = fixture(t);
  f.interruptWorktree();
  const { wt } = seedBundle(f);
  const out = f.json(OVERVIEW_ARGS);
  const by = Object.fromEntries(out.issues.map((i) => [i.number, i]));

  assert.deepEqual(out.roots, [12, 20, 129]);
  assert.deepEqual(out.issues.map((i) => i.number), [10, 11, 12, 13, 20, 21, 22, 23, 129]);
  assert.deepEqual(out.dependencies.cycles, [[20, 21]]);
  assert.equal(out.dependencies.order, null);
  assert.deepEqual([out.dependencies.missing, out.dependencies.notIssue, out.dependencies.unknown], [[22], [23], [13]]);
  assert.deepEqual(out.dependencies.ready, [11, 129]);
  assert.ok(out.dependencies.edges.some((e) => e.from === 11 && e.to === 12));
  assert.match(out.mermaid, /^flowchart LR\n/);
  assert.match(out.mermaid, /i11 --> i12/);

  assert.deepEqual(by[12].waitingOn, [11, 13]);
  assert.equal(by[12].statusLabel, 'status:in-process');
  assert.deepEqual(by[12].worktrees.map((w) => w.path), [wt]);
  assert.deepEqual(by[12].agents, [{ name: 'issue-12', status: 'working', role: 'start' }]);
  assert.deepEqual(by[12].review, { status: 'reviewed', blocking: 1, reviewedSha: 'a'.repeat(40) });
  assert.deepEqual(by[12].evidence, { location: 'worktree', before: 1, after: 0, comment: true });
  assert.equal(by[12].pr, null);
  assert.deepEqual(by[12].scheduler.map((e) => [e.prNumber, e.status]), [[42, 'waiting']]);
  assert.deepEqual(by[11].pr, { number: 40, state: 'OPEN', url: 'https://github.com/o/r/pull/40', isDraft: false, ci: 'fail' });
  assert.deepEqual(by[11].evidence, { location: 'main', before: 0, after: 1, comment: false });
  assert.equal(by[10].tracker, 'done');
  assert.equal(by[10].pr.ci, 'none');
  assert.equal(by[13].tracker, 'unknown');
  assert.equal(by[129].operations.length, 1);
  assert.equal(by[129].operations[0].active, false);

  const create = out.flow.operations.find((o) => o.operationType === 'worktree-create');
  assert.deepEqual([create.total, create.completed, create.unfinished, create.durationMs.count], [2, 1, 1, 1]);
  assert.deepEqual(out.flow.merge.waitMs, { count: 1, medianMs: 600_000, maxMs: 600_000 });
  assert.equal(out.flow.merge.waitingNow, 1);
  assert.deepEqual(out.flow.merge.holdReasons, [{ reason: 'CI 대기', count: 2 }, { reason: '리뷰 대기', count: 1 }]);
  assert.deepEqual(out.sources, { tracker: 'unknown', pulls: 'ok', agents: 'ok' });

  const human = f.start(OVERVIEW_ARGS);
  assert.equal(human.code, 0, human.err);
  assert.match(human.out, /#12● 막힘 ← #11 #13/);
  assert.match(human.out, /✗ 순환: #20 → #21/);
  assert.match(human.out, /PR {8}#40 OPEN {2}CI fail/);
  assert.match(human.out, /HOLD 2 {2}CI 대기/);
  assert.match(human.out, /실행 승인의 근거가 아니다/);
  const chart = f.start([...OVERVIEW_ARGS, '--mermaid']);
  assert.ok(chart.out.includes(`\`\`\`mermaid\n${out.mermaid}\n\`\`\``));
});

test('#471 overview 는 본문에는 없고 Blocked by 에만 있는 선행도 간선으로 보고 ready 에서 뺀다(gate 와 같은 판정)', (t) => {
  const f = fixture(t);
  const issues = path.join(f.dir, 'issues');
  mkdirSync(issues, { recursive: true });
  for (const n of [30, 31]) {
    writeFileSync(path.join(issues, `${n}.json`), JSON.stringify({
      number: n, title: `issue ${n}`, state: 'OPEN', labels: [], body: '본문\n', url: `https://github.com/o/r/issues/${n}`,
    }));
  }
  const none = { nodes: [], totalCount: 0 };
  writeFileSync(path.join(issues, '30.rel.json'), JSON.stringify({
    url: 'https://github.com/o/r/issues/30', parent: null, subIssues: none, blocking: none,
    blockedBy: { nodes: [{ number: 31, state: 'OPEN', url: 'https://github.com/o/r/issues/31' }], totalCount: 1 },
  }));
  const out = f.json(['overview', '30']);
  assert.deepEqual(out.issues.map((i) => i.number), [31, 30]);
  assert.deepEqual(out.dependencies.ready, [31]);
  assert.ok(out.dependencies.edges.some((e) => e.from === 31 && e.to === 30));
  assert.deepEqual(out.issues.find((i) => i.number === 30).waitingOn, [31]);
});

test('#535 overview 는 표시할 PR 의 CI 만 읽고 미검사 CI 와 구분한다', (t) => {
  const f = fixture(t);
  f.env.GH_REPO = 'github.com/o/r';
  writeFileSync(path.join(f.dir, 'pulls.json'), JSON.stringify([
    { number: 40, state: 'OPEN', url: 'https://github.com/o/r/pull/40', headRefName: 'fix/129-tab', isDraft: true, statusCheckRollup: [] },
    { number: 41, state: 'MERGED', url: 'https://github.com/o/r/pull/41', headRefName: 'fix/128-old', isDraft: false, statusCheckRollup: [] },
  ]));
  const normal = f.json(['overview', '129']);
  assert.equal(normal.issues[0].pr.ci, 'none');
  assert.deepEqual(f.calls().split('\n').filter((line) => line.startsWith('gh pr view ')).map((line) => line.split(' ')[3]), ['40']);
  assert.doesNotMatch(f.calls(), /^gh pr list .*statusCheckRollup/m);
});

test('#535 overview 의 GraphQL 제한은 PR 목록과 CI 실패를 구분한다', (t) => {
  const f = fixture(t);
  f.env.GH_REPO = 'github.com/o/r';
  const mark = (name, body) => writeFileSync(path.join(f.dir, name), body);
  mark('pulls-rate-limited', '');
  mark('pulls-rest.json', JSON.stringify([
    { number: 41, state: 'closed', merged_at: '2026-12-10T00:00:00Z', html_url: 'https://github.com/o/r/pull/41', head: { ref: 'fix/129-old' }, draft: false },
    { number: 40, state: 'open', merged_at: null, html_url: 'https://github.com/o/r/pull/40', head: { ref: 'fix/129-tab' }, draft: true },
  ]));
  const out = f.json(['overview', '129']);
  assert.equal(out.sources.pulls, 'ok');
  assert.deepEqual(out.issues[0].pr, { number: 40, state: 'OPEN', url: 'https://github.com/o/r/pull/40', isDraft: true, ci: 'unknown' });
  const merged = { number: 41, state: 'closed', merged_at: '2026-12-10T00:00:00Z', html_url: 'https://github.com/o/r/pull/41', head: { ref: 'fix/129-old' }, draft: false };
  mark('pulls-rest.json', JSON.stringify([merged]));
  assert.equal(f.json(['overview', '129']).issues[0].pr.state, 'MERGED');
  mark('pulls-rest.json', JSON.stringify([{ ...merged, merged_at: null }]));
  assert.equal(f.json(['overview', '129']).issues[0].pr.state, 'CLOSED');
  mark('pulls-rest.json', JSON.stringify([{ ...merged, merged_at: undefined }]));
  assert.equal(f.json(['overview', '129']).sources.pulls, 'unknown');
});

test('#535 착수 gate 는 REST 선행이 닫혔으면 ready, 열려 있으면 blocked, 관계를 읽지 못하면 unverified 다', (t) => {
  const f = fixture(t);
  f.env.GH_REPO = 'github.com/o/r';
  const issue = (number, state, blockers) => ({
    number, state, body: null, labels: [], html_url: `https://github.com/o/r/issues/${number}`,
    parent_issue_url: null, sub_issues_summary: { total: 0 },
    issue_dependencies_summary: { total_blocked_by: blockers, total_blocking: 0 },
  });
  mkdirSync(path.join(f.dir, 'rest/129/dependencies'), { recursive: true });
  const rest = (endpoint, body) => writeFileSync(path.join(f.dir, 'rest', `${endpoint}.json`), JSON.stringify(body));
  rest('129', issue(129, 'open', 1));
  rest('128', issue(128, 'closed', 0));
  rest('129/dependencies/blocked_by', [[issue(128, 'closed', 0)]]);
  const gate = () => f.start(['gate', '129']);
  const ready = gate();
  assert.equal(ready.code, 0, ready.out + ready.err);
  assert.match(ready.out, /^GATE=ready$/m);
  rest('128', issue(128, 'open', 0));
  rest('129/dependencies/blocked_by', [[issue(128, 'open', 0)]]);
  const blocked = gate();
  assert.equal(blocked.code, 2);
  assert.match(blocked.out, /^GATE=blocked\nGATE_REASONS=BLOCKED_BY$/m);
  rmSync(path.join(f.dir, 'rest/129/dependencies/blocked_by.json'));
  const unverified = gate();
  assert.equal(unverified.code, 2, unverified.out + unverified.err);
  assert.match(unverified.out, /^GATE=unverified\nGATE_REASONS=UNVERIFIED$/m);
  const override = f.start(['gate', '129', '--allow-pending-predecessors']);
  assert.equal(override.code, 0, override.out + override.err);
  assert.match(override.out, /^GATE_BYPASSED=UNVERIFIED$/m);
});

for (const [scenario, failingIssue, closedParent, parentRepo = 'o/r'] of [
  ['자기 이슈', 129, 128],
  ['접근한 조상', 128, 127],
  ['번호가 같은 외부 부모를 둔 자기 이슈', 129, 129, 'o/other'],
]) {
  test(`#535 ${scenario}의 관계 목록 조회가 실패해도 확인된 닫힌 부모를 우회할 수 없다`, (t) => {
    const f = fixture(t);
    f.env.GH_REPO = 'github.com/o/r';
    const issue = (number, state, parent, blocking, repo = 'o/r') => ({
      number, state, body: null, labels: [], html_url: `https://github.com/${repo}/issues/${number}`,
      url: `https://api.github.com/repos/${repo}/issues/${number}`,
      parent_issue_url: parent === null ? null : `https://api.github.com/repos/${parentRepo}/issues/${parent}`,
      sub_issues_summary: { total: 0 }, issue_dependencies_summary: { total_blocked_by: 0, total_blocking: blocking },
    });
    const rest = (endpoint, body) => {
      const file = path.join(f.dir, 'rest', `${endpoint}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(body));
    };
    const closed = issue(closedParent, 'closed', null, 0, parentRepo);
    rest(`${failingIssue}`, issue(failingIssue, 'open', closedParent, 1));
    rest(`${failingIssue}/parent`, closed);
    if (failingIssue === 128) {
      rest('129', issue(129, 'open', 128, 0));
      rest('129/parent', issue(128, 'open', 127, 1));
    }

    const override = f.start(['gate', '129', '--allow-pending-predecessors']);
    const normal = f.start(['gate', '129']);
    assert.equal(override.code, 2, override.out + override.err);
    assert.match(override.out, /^GATE=blocked\nGATE_REASONS=PARENT_CLOSED$/m);
    assert.match(override.out, /^GATE_BYPASSED=UNVERIFIED$/m);
    assert.equal(normal.code, 2, normal.out + normal.err);
    assert.match(normal.out, /^GATE=blocked\nGATE_REASONS=UNVERIFIED,PARENT_CLOSED$/m);
  });
}

test('overview 는 조회하지 못한 원격 상태를 unknown 으로 내고 로컬 상태는 그대로 보여 준다', (t) => {
  const f = fixture(t);
  seedBundle(f);
  rmSync(path.join(f.dir, 'pulls.json'));
  rmSync(path.join(f.dir, 'issues', '11.json'));
  const out = f.json(['overview', '12']);
  const by = Object.fromEntries(out.issues.map((i) => [i.number, i]));
  assert.deepEqual(out.sources, { tracker: 'unknown', pulls: 'unknown', agents: 'ok' });
  assert.equal(by[11].tracker, 'unknown');
  assert.deepEqual(by[12].pr, { number: null, state: 'unknown', url: null, isDraft: null, ci: 'unknown' });
  assert.deepEqual(by[12].waitingOn, [11, 13]);
  assert.equal(by[12].review.blocking, 1);

  const ghCalls = () => f.calls().split('\n').filter((line) => line.startsWith('gh ')).length;
  writeFileSync(path.join(f.dir, 'pulls.json'), JSON.stringify(Array.from({ length: 200 }, (_, i) => ({
    number: 1000 + i, state: 'MERGED', url: null, isDraft: false, headRefName: `feat/${5000 + i}-x`, statusCheckRollup: [],
  }))));
  assert.equal(f.json(['overview', '12']).issues.find((i) => i.number === 12).pr.state, 'unknown', '상한까지 찬 목록에 없는 PR 은 없다고 하지 않는다');
  rmSync(path.join(f.dir, 'pulls.json'));

  const before = ghCalls();
  const offline = f.json(['overview', '12', '--offline']);
  assert.equal(ghCalls(), before, '--offline 은 gh 를 부르지 않는다');
  assert.deepEqual(offline.sources, { tracker: 'skipped', pulls: 'skipped', agents: 'ok' });
  assert.deepEqual(offline.issues.map((i) => [i.number, i.tracker, i.pr.state]), [[12, 'unknown', 'unknown']]);

  const human = f.start(['overview', '12']);
  assert.match(human.out, /원격 조회: 트래커 unknown\(조회 실패\) · PR unknown\(조회 실패\)/);
  const missing = f.start(['overview', '--json']);
  assert.equal(missing.code, 2);
  assert.equal(JSON.parse(missing.out).error.code, 'INVALID_REQUEST');
});

test('overview 는 손상된 review.json·scheduler 이력에서도 멈추지 않는다', (t) => {
  const f = fixture(t);
  const { wt } = seedBundle(f);
  writeFileSync(path.join(wt, '.issue', '12', 'evidence', 'review.json'), JSON.stringify({ status: 'reviewed', reviewedSha: 7, findings: 'x' }));
  f.writeSchedule('main', {
    42: { prNumber: 42, issueId: 12, status: 'waiting', reasons: [], retryCount: 0, settledOperations: [], history: [null, { status: 'waiting', at: '2026-12-01T00:00:00Z', reason: 'CI 대기' }, 3] },
    43: { prNumber: 43, issueId: 11, status: 'waiting', reasons: [], retryCount: 0, settledOperations: [], history: [7, 'x', { status: 3 }] },
    44: { prNumber: 44, issueId: 12, status: 'blocked', reasons: [], retryCount: 0, settledOperations: [], history: [] },
    45: null,
  });
  const out = f.json(['overview', '12']);
  assert.deepEqual(out.issues.find((i) => i.number === 12).review, { status: 'reviewed', blocking: null, reviewedSha: null });
  assert.deepEqual(out.flow.merge.holdReasons, [{ reason: 'CI 대기', count: 1 }]);
  assert.equal(out.flow.merge.waitingNow, 3, '이력이 없어도 항목 상태로 대기를 센다');
  assert.deepEqual(out.issues.find((i) => i.number === 12).scheduler.map((e) => e.prNumber), [42, 44]);
  assert.ok(f.json(['doctor', '--offline']).findings.some((x) => x.code === 'SCHEDULER_CORRUPT'), '손상된 항목은 숨기지 않는다');
  for (const command of ['queue', 'doctor']) assert.equal(f.start([command, '--offline'].slice(0, command === 'doctor' ? 2 : 1)).code, 0);
  const human = f.start(['overview', '12']);
  assert.equal(human.code, 0, human.err);
});

test('overview 의 --json 출력이 references/observe.md 의 구조와 같다', (t) => {
  const f = fixture(t);
  f.interruptWorktree();
  seedBundle(f);
  writeFileSync(path.join(f.common, 'samsara', 'scheduler', 'broken.json'), '{');
  const shape = documentedShapes().overview;
  const out = f.json(OVERVIEW_ARGS);
  assert.equal(out.schema, 'samsara-observe/v1');
  assert.equal(out.command, 'overview');
  const seen = new Set();
  assertShape(out, shape, 'overview', seen);
  assert.deepEqual(arrayPaths(shape).filter((p) => !seen.has(p)), [], 'overview: 원소로 대조하지 못한 배열');
});

test('#355 손상·무효 설정은 doctor 가 settings [error] 와 조치로 알린다', (t) => {
  const f = fixture(t);
  const user = path.join(f.env.HOME, '.issue', 'settings.json');
  const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [body, code, detail] of [
    ['{"worktree":{"layout":', 'SETTINGS_CORRUPT', 'JSON 이 아니다. 원본은 그대로 두었다.'],
    ['[]', 'SETTINGS_CORRUPT', 'JSON 객체가 아니다. 원본은 그대로 두었다.'],
    ['{"worktree":"sibling"}', 'SETTINGS_INVALID', 'worktree: 객체여야 한다'],
  ]) {
    writeFileSync(user, body);
    const r = f.start(['doctor', '--offline']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^\[error\] settings: /m);
    assert.match(r.out, new RegExp(`^✗ ${code}  ${esc(user)} — ${esc(detail)}`, 'm'), '코드 한 번, 파일과 사유');
    assert.doesNotMatch(r.out, /✗ (SETTINGS_\w+) {2}\1:/, '코드를 한 줄에 두 번 쓰지 않는다');
    assert.doesNotMatch(r.out, /undefined/);
    const found = f.json(['doctor', '--offline']).findings.find((x) => x.code === code);
    assert.ok(found.message.startsWith(`${user} — ${detail}`), found.message);
    assert.match(r.out, /조치: .*settings\.json/);
    assert.match(r.out, /결과: 조치가 필요한 문제 있음/);
  }
  writeFileSync(user, '{"worktree":{"layout":"sibling"}}');
  rmSync(path.join(f.repo, '.issue', 'settings.json'));
  mkdirSync(path.join(f.repo, '.issue', 'settings.json'));
  const repoDir = f.json(['doctor']);
  assert.equal(repoDir.ok, false);
  assert.ok(repoDir.findings.some((x) => x.code === 'SETTINGS_UNREADABLE'));
  assert.equal(repoDir.checks.find((c) => c.name === 'tracker').status, 'skipped', '설정을 못 읽으면 트래커를 건너뛰고 doctor 는 끝까지 돈다');
});

test('#355 타입이 틀린 설정에 든 credential 값은 doctor 텍스트·JSON 출력에 남지 않는다', (t) => {
  const f = fixture(t);
  const secret = 'hunter2-doctor-leak';
  const user = path.join(f.env.HOME, '.issue', 'settings.json');
  const bodies = [
    JSON.stringify({ worktree: [{ password: secret }], git: { baseBranch: { password: secret } }, provider: { type: [secret] } }),
    `{"password":"${secret}",`,
    JSON.stringify({ schemaVersion: [{ password: secret }] }),
  ];
  for (const body of bodies) {
    writeFileSync(user, body);
    const text = f.start(['doctor', '--offline']);
    const json = f.start(['doctor', '--offline', '--json']);
    for (const r of [text, json]) {
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /SETTINGS_(INVALID|CORRUPT)/);
      assert.doesNotMatch(r.out + r.err, new RegExp(secret), body);
    }
  }
  writeFileSync(user, bodies[0]);
  const text = f.start(['doctor', '--offline']).out;
  assert.match(text, /worktree: 객체여야 한다/);
  assert.match(text, /git\.baseBranch: string 이어야 한다/);
  assert.match(text, /provider\.type: string 이어야 한다/);
});

test('#355 손상 scheduler 파일만 있으면 queue 가 "기록이 없다"를 함께 내지 않고 doctor 요약이 손상 수를 센다', (t) => {
  const f = fixture(t);
  const dir = path.join(f.common, 'samsara', 'scheduler');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'deadbeefdeadbeef.json'), '{"schemaVersion":');
  const queue = f.start(['queue']);
  assert.equal(queue.code, 0, queue.err);
  assert.doesNotMatch(queue.out, /기록이 없다/);
  assert.match(queue.out, /읽지 못한 scheduler 파일 deadbeefdeadbeef\.json \(SCHEDULER_CORRUPT\)/);
  assert.match(f.start(['doctor', '--offline']).out, /\[error\] queue: scheduler 0개, 읽지 못한 파일 1개/);
});

test('#355 허용값 밖 status 항목은 손상으로 보고하고 나머지 항목과 overview 는 그대로 보여 준다', (t) => {
  const f = fixture(t);
  f.writeSchedule('main', {
    11: { prNumber: 11, issueId: 129, status: 'bogus', retryCount: 0, settledOperations: [], history: [] },
    12: { prNumber: 12, issueId: 130, status: 'waiting', retryCount: 0, settledOperations: [], history: [] },
  });
  const queue = f.json(['queue']);
  assert.deepEqual(queue.queues[0].entries.map((e) => e.prNumber), [12]);
  assert.equal(queue.unreadable[0].error, 'SCHEDULER_CORRUPT');
  const human = f.start(['queue']);
  assert.match(human.out, /PR #12 #130 {2}waiting/);
  assert.match(human.out, /✗ 읽지 못한 scheduler 파일 .*\(SCHEDULER_CORRUPT\)/);
  assert.equal(f.json(['doctor', '--offline']).ok, false);
  const overview = f.json(['overview', '129', '--offline']);
  assert.deepEqual(overview.schedulerUnreadable.map((u) => u.error), ['SCHEDULER_CORRUPT']);
  assert.match(f.start(['overview', '129', '--offline']).out, /✗ 읽지 못한 scheduler 파일 .*\(SCHEDULER_CORRUPT\)/);
});

test('#355 Journal 디렉터리가 dangling symlink 면 operations 는 exit 1 이고 doctor 는 [error] 진단으로 내며 코드를 한 번만 적는다', (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.common, 'samsara'), { recursive: true });
  symlinkSync(path.join(f.dir, 'nowhere'), path.join(f.common, 'samsara', 'journal'));
  const r = f.start(['operations']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /^✗ JOURNAL_UNSAFE_PATH: 디렉터리가 아니거나 symlink 다/);
  assert.doesNotMatch(r.err, /JOURNAL_UNSAFE_PATH: JOURNAL_UNSAFE_PATH/);
  const doctor = f.start(['doctor', '--offline']);
  assert.equal(doctor.code, 0, doctor.err);
  assert.match(doctor.out, /^\[error\] journal: /m);
  assert.match(doctor.out, /^✗ JOURNAL_UNSAFE_PATH  Journal 폴더를 쓰거나 읽을 수 없다: 디렉터리가 아니거나 symlink 다: .*\n {4}조치: \S/m);
  assert.doesNotMatch(doctor.out, /JOURNAL_UNSAFE_PATH: JOURNAL_UNSAFE_PATH/);
});

test('#355 읽을 권한이 없는 Journal 파일은 읽지 못한 파일로 세고 나머지 기록을 보인다', { skip: process.platform === 'win32' ? 'Windows 의 chmod 0 은 읽기를 막지 않는다' : process.getuid?.() === 0 ? 'root 는 권한 0 파일도 읽는다' : false }, async (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.common, 'samsara', 'journal'), { recursive: true });
  const journal = await import(fileURLToPath(new URL('./issue-journal.mjs', import.meta.url)));
  const wt = path.join(f.dir, 'gone');
  let op = journal.beginOperation({ cwd: f.repo, operationType: 'worktree-cleanup', idempotencyKey: `worktree-cleanup:${wt}`, issueId: null, worktreePath: wt });
  op = journal.transition(op, 'prepared');
  journal.transition(op, 'running');
  const locked = path.join(f.common, 'samsara', 'journal', 'zz-locked.json');
  writeFileSync(locked, '{}');
  chmodSync(locked, 0);

  const r = f.start(['operations']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`worktree-cleanup #- {2}running {2}${op.operationId}`));
  assert.match(r.out, /✗ 읽지 못한 Journal 파일 zz-locked\.json \(JOURNAL_PERMISSION_DENIED\)/);
  assert.doesNotMatch(`${r.out}${r.err}`, /EACCES|permission denied/);
  assert.deepEqual(f.json(['operations']).unreadable, [{ file: 'zz-locked.json', error: 'JOURNAL_PERMISSION_DENIED' }]);
  assert.match(f.start(['doctor', '--offline']).out, /✗ JOURNAL_PERMISSION_DENIED {2}Journal 파일을 읽지 못했다: zz-locked\.json/);
});

test('#355 doctor(비오프라인 포함)는 사용자 설정을 쓰지 않는다: 내용·mtime 이 그대로다', (t) => {
  const f = fixture(t, { openIssues: [] });
  const user = path.join(f.env.HOME, '.issue', 'settings.json');
  const before = () => `${lstatSync(user).mtimeMs} ${readFileSync(user, 'utf8')}`;
  const snapshot = before();
  for (const args of [['doctor'], ['doctor', '--offline'], ['doctor', '--json'], ['overview', '129']]) {
    const r = f.start(args);
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`);
    assert.equal(before(), snapshot, `${args.join(' ')} 가 ${user} 를 바꿨다`);
  }
});

test('#355 legacy 설정만 있으면 doctor 는 옮기지 않고 "이전 필요" 로 보고한다', (t) => {
  const f = fixture(t, { openIssues: [] });
  const user = path.join(f.env.HOME, '.issue', 'settings.json');
  const legacy = path.join(f.env.HOME, '.issue-plugin', 'settings.json');
  mkdirSync(path.dirname(legacy), { recursive: true });
  writeFileSync(legacy, '{"worktree":{"layout":"sibling"}}\n');
  rmSync(user);
  const stamp = `${lstatSync(legacy).mtimeMs} ${readFileSync(legacy, 'utf8')}`;
  const out = f.json(['doctor']);
  assert.equal(existsSync(user), false, 'doctor 가 legacy 설정을 옮겼다');
  assert.equal(`${lstatSync(legacy).mtimeMs} ${readFileSync(legacy, 'utf8')}`, stamp);
  const pending = out.findings.find((x) => x.code === 'SETTINGS_MIGRATION_PENDING');
  assert.equal(pending?.severity, 'warn');
  assert.match(pending.message, /^이전 필요: /);
  assert.equal(out.checks.find((c) => c.name === 'settings').status, 'warn');
  assert.equal(out.checks.find((c) => c.name === 'tracker').status, 'ok', '트래커 점검은 legacy 설정을 읽어 그대로 돈다');
  assert.equal(f.start(['overview', '129']).code, 0);
  assert.equal(existsSync(user), false, 'overview 도 옮기지 않는다');
});
