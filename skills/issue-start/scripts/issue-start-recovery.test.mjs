import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { beginOperation, journalDir, listOperations, transition } from './issue-journal.mjs';

const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));
const BRANCH = 'fix/129-herdr-tab';
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

/**
 * #471: worktree 는 착수 게이트를 트래커에 실시간으로 묻는다. `issue view` 만 열린 이슈·빈 관계(관계 필드를 물으면)로 답하고
 * 나머지 명령은 실제 gh 로 넘기는 가짜 gh 를 basePath 앞에 둔 PATH. 게이트와 무관한 테스트가 네트워크 없이 ready 를 받는다.
 */
function gateGhPath(basePath = process.env.PATH) {
  const bin = mkdtempSync(path.join(tmpdir(), 'gate-gh-'));
  process.on('exit', () => rmSync(bin, { recursive: true, force: true }));
  const real = spawnSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8', env: { ...process.env, PATH: basePath } }).stdout.trim();
  writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/sh',
    '[ "$1 $2" = "api --hostname" ] && exit 0',
    'if [ "$1 $2" = "issue view" ]; then',
    '  case "$*" in',
    '    *blockedBy*) printf \'{"url":"https://github.com/o/r/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\\n\' "$3" ;;',
    '    *) printf \'{"number":%s,"title":"t","state":"OPEN","body":"","labels":[],"url":"https://github.com/o/r/issues/%s"}\\n\' "$3" "$3" ;;',
    '  esac',
    '  exit 0',
    'fi',
    real ? `exec "${real}" "$@"` : 'exit 1',
  ].join('\n'), { mode: 0o755 });
  return `${bin}${path.delimiter}${basePath}`;
}
const GATE_PATH = gateGhPath();

/** PATH 앞에 두는 git. SAMSARA_FAULT 가 가리키는 순간에 부모(issue-start)를 신호로 죽인다. */
const WRAPPER = `#!/bin/sh
REAL=${REAL_GIT}
case "$SAMSARA_FAULT" in
after-branch)
  if [ "$1" = branch ] && [ "$2" = --no-track ]; then
    "$REAL" "$@" || exit $?
    kill -9 $PPID
    exit 137
  fi;;
after-add)
  if [ "$1" = worktree ] && [ "$2" = add ]; then "$REAL" "$@"; kill -\${SAMSARA_FAULT_SIGNAL:-9} $PPID; exit 137; fi;;
before-metadata)
  if [ "$1" = worktree ] && [ "$2" = add ]; then "$REAL" "$@"; s=$?; [ $s = 0 ] && : > "$SAMSARA_FAULT_MARK"; exit $s; fi
  if [ "$1" = worktree ] && [ "$2" = list ] && [ -e "$SAMSARA_FAULT_MARK" ]; then rm -f "$SAMSARA_FAULT_MARK"; "$REAL" "$@"; kill -9 $PPID; exit 137; fi;;
fail-status)
  if [ "$1" = status ] || [ "$2" = status ]; then echo "fatal: injected" >&2; exit 128; fi;;
esac
exec "$REAL" "$@"
`;

function sh(cwd, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
}

function fixture(t, { ignoreCommitted = true } = {}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-start-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'), WRAPPER);
  chmodSync(path.join(bin, 'git'), 0o755);
  // native Provider 의 흐름을 본다. 미설정은 장비에 wt 가 있으면 Worktrunk 를 고르므로 명시한다(#435).
  writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"},"git":{"provider":"native"}}\n');
  const env = {
    ...process.env, HOME: home, PATH: `${bin}:${GATE_PATH}`, SAMSARA_FAULT_MARK: path.join(dir, 'mark'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const g = (...args) => {
    const r = sh(repo, REAL_GIT, args, env);
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`);
    return r.out.trim();
  };
  sh(dir, REAL_GIT, ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')], env);
  sh(dir, REAL_GIT, ['init', '-q', '-b', 'main', repo], env);
  if (ignoreCommitted) writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  if (!ignoreCommitted) writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${path.join(dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  g('push', '-q', 'origin', 'main'); g('fetch', '-q', 'origin'); g('remote', 'set-head', 'origin', 'main');
  mkdirSync(path.join(repo, '.issue/129'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/129/issue.json'), JSON.stringify({ number: 129, labels: [{ name: 'bug' }], body: '본문\n' }));
  writeFileSync(path.join(repo, '.issue/settings.json'), JSON.stringify({ git: { baseBranch: 'main' } }));

  const wt = path.join(dir, 'repo-issue-129');
  const run = (args = [], fault = {}) => {
    const result = sh(repo, process.execPath,
      [SCRIPT, 'worktree', '129', '--slug', 'herdr-tab', '--no-status', ...args],
      { ...env, ...(fault.name ? { SAMSARA_FAULT: fault.name, SAMSARA_FAULT_SIGNAL: fault.signal ?? '9' } : {}) });
    if (process.platform !== 'linux' && result.signal && fault.name) {
      // Isolated fixture: simulate the operator clearing unverifiable locks after the injected crash.
      for (const name of ['issue-129.lock', 'git-admin.lock']) rmSync(path.join(repo, '.git', 'samsara', 'locks', name), { force: true });
    }
    return result;
  };
  const records = () => listOperations(repo).map((item) => item.record);
  const attachedWorktrees = () => g('worktree', 'list', '--porcelain').split('\n').filter((l) => l === `branch refs/heads/${BRANCH}`).length;
  const branches = () => g('for-each-ref', '--format=%(refname)', 'refs/heads/fix/').split('\n').filter(Boolean);
  return { dir, repo, wt, env, g, run, records, attachedWorktrees, branches };
}

const recoveryLine = (out) => out.match(/^RECOVERY=\S+ (\S+) retryable=(\S+) action=(\S+)$/m)?.slice(1) ?? null;

function assertCompletedOnce(f) {
  assert.deepEqual(f.branches(), [`refs/heads/${BRANCH}`]);
  assert.equal(f.attachedWorktrees(), 1);
  assert.ok(existsSync(path.join(f.wt, '.issue/129/issue.json')));
  assert.equal(readdirSync(f.dir).filter((name) => name.startsWith('repo-issue-129')).length, 1);
  assert.ok(f.records().every((r) => r.status === 'completed'), JSON.stringify(f.records().map((r) => r.status)));
}

for (const [stage, fault, action] of [
  ['브랜치 생성 후', { name: 'after-branch' }, 'attach-worktree'],
  ['worktree add 후', { name: 'after-add' }, 'copy-issue-metadata'],
  ['메타데이터 복사 전', { name: 'before-metadata' }, 'copy-issue-metadata'],
  ['worktree add 후 SIGTERM', { name: 'after-add', signal: 'TERM' }, 'copy-issue-metadata'],
]) {
  test(`${stage} 중단되면 재실행이 알리고 멈추며, --recover 로 중복 없이 끝난다`, (t) => {
    const f = fixture(t);
    const killed = f.run([], fault);
    assert.equal(killed.signal, fault.signal ? 'SIGTERM' : 'SIGKILL');
    assert.equal(f.records()[0].status, 'running');

    const again = f.run();
    assert.equal(again.code, 7, again.err);
    assert.deepEqual(recoveryLine(again.out), ['partially-executed', 'true', action]);
    assert.match(again.out, /^RECOVERY_HOLD=1$/m);
    assert.equal(f.records()[0].status, 'recovery-required');

    const recovered = f.run(['--recover']);
    assert.equal(recovered.code, 0, recovered.err);
    assert.match(recovered.out, /^WORKTREE_PATH=/m);
    assertCompletedOnce(f);
    assert.ok(f.records().some((r) => r.errorCode === 'RECOVERED' && r.recoveryAction === action));
  });
}

test('git worktree add 가 실패해 recovery-required 로 남은 기록도 --recover 로 남은 단계만 이어서 끝난다', (t) => {
  const f = fixture(t);
  const hooks = path.join(f.dir, 'hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  f.g('config', 'core.hooksPath', hooks);
  assert.notEqual(f.run().code, 0);
  assert.equal(f.records()[0].status, 'recovery-required');
  f.g('config', '--unset', 'core.hooksPath');

  const plain = f.run();
  assert.equal(plain.code, 7, plain.err);
  const recovered = f.run(['--recover']);
  assert.equal(recovered.code, 0, recovered.err);
  assert.equal(recoveryLine(recovered.out)[0], 'partially-executed');
  assertCompletedOnce(f);
});

test('중단된 기록과 다른 브랜치로 다시 요청하면 --recover 로도 남의 단계를 이어서 하지 않는다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-branch' });
  const r = sh(f.repo, process.execPath, [SCRIPT, 'worktree', '129', '--slug', 'other-slug', '--no-status', '--recover'], f.env);
  assert.equal(r.code, 7, r.err);
  assert.match(r.err, /이어서 실행하지 않는다/);
  assert.deepEqual(f.branches(), [`refs/heads/${BRANCH}`]);
  assert.equal(f.attachedWorktrees(), 0);
});

test('중단 뒤 다른 주체가 브랜치를 옮겼으면 --recover 로도 진행하지 않고 보류한다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-branch' });
  const moved = f.g('commit-tree', f.g('rev-parse', `${BRANCH}^{tree}`), '-p', BRANCH, '-m', 'other agent');
  f.g('update-ref', `refs/heads/${BRANCH}`, moved);

  for (const args of [[], ['--recover']]) {
    const r = f.run(args);
    assert.equal(r.code, 7, r.err);
    assert.deepEqual(recoveryLine(r.out), ['externally-modified', 'false', 'inspect']);
  }
  assert.equal(f.g('rev-parse', BRANCH), moved);
  assert.equal(f.attachedWorktrees(), 0);
  assert.equal(existsSync(f.wt), false);
  assert.equal(f.records()[0].errorCode, 'EXTERNALLY_MODIFIED');
});

test('중단 뒤 다른 주체가 워크트리에서 커밋했거나 다른 경로에 붙였으면 보류한다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  writeFileSync(path.join(f.wt, 'b.txt'), 'b\n');
  assert.equal(sh(f.wt, REAL_GIT, ['add', 'b.txt'], f.env).code, 0);
  assert.equal(sh(f.wt, REAL_GIT, ['commit', '-qm', 'other'], f.env).code, 0);
  const r = f.run(['--recover']);
  assert.equal(r.code, 7, r.err);
  assert.deepEqual(recoveryLine(r.out), ['externally-modified', 'false', 'inspect']);

  const g = fixture(t);
  g.run([], { name: 'after-branch' });
  g.g('worktree', 'add', '-q', path.join(g.dir, 'elsewhere'), BRANCH);
  const elsewhere = g.run(['--recover']);
  assert.equal(elsewhere.code, 7, elsewhere.err);
  assert.deepEqual(recoveryLine(elsewhere.out), ['conflicting-state', 'false', 'inspect']);
});

test('dirty 워크트리의 사용자 변경은 재조정과 --recover 를 거쳐도 그대로 남는다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'before-metadata' });
  writeFileSync(path.join(f.wt, 'a.txt'), 'user edit\n');
  writeFileSync(path.join(f.wt, 'untracked.txt'), 'keep\n');
  for (const args of [[], ['--recover'], ['--dry-run', '--recover']]) {
    const r = f.run(args);
    assert.deepEqual(recoveryLine(r.out), ['externally-modified', 'false', 'inspect'], args.join(' '));
  }
  assert.equal(readFileSync(path.join(f.wt, 'a.txt'), 'utf8'), 'user edit\n');
  assert.equal(readFileSync(path.join(f.wt, 'untracked.txt'), 'utf8'), 'keep\n');
  assert.match(f.g('-C', f.wt, 'status', '--porcelain'), /a\.txt/);
});

test('실제 상태를 확정할 수 없으면 unknown-state 로 보고하고 재시도 가능으로 표시하지 않는다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  const r = sh(f.repo, process.execPath, [SCRIPT, 'worktree', '129', '--slug', 'herdr-tab', '--no-status', '--recover'],
    { ...f.env, SAMSARA_FAULT: 'fail-status' });
  assert.equal(r.code, 7, r.err);
  assert.deepEqual(recoveryLine(r.out), ['unknown-state', 'false', 'inspect']);
  assert.equal(f.records()[0].status, 'running');
});

test('워크트리 폴더가 사라져 unknown-state 면 확정하지 못한 이유로 그 경로를 보인다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  rmSync(f.wt, { recursive: true, force: true });
  const r = f.run(['--recover']);
  assert.equal(r.code, 7, r.err);
  assert.deepEqual(recoveryLine(r.out), ['unknown-state', 'false', 'inspect']);
  assert.ok(r.err.includes(`조회하지 못했다: 워크트리로 등록된 경로 ${f.wt} 가 없다`), r.err);
});

test('복사 도중 끊겨 대상에 잘렸거나 내용이 다른 메타데이터가 있으면 완료로 보지 않고 --recover 가 원본대로 맞춘다', (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.repo, '.issue/129/plan.md'), '# plan\n');
  f.run([], { name: 'after-add' });
  mkdirSync(path.join(f.wt, '.issue/129'), { recursive: true });
  writeFileSync(path.join(f.wt, '.issue/129/issue.json'), '');
  writeFileSync(path.join(f.wt, '.issue/129/plan.md'), '# PLAN\n');

  const again = f.run();
  assert.equal(again.code, 7, again.err);
  assert.deepEqual(recoveryLine(again.out), ['partially-executed', 'true', 'copy-issue-metadata']);
  assert.match(again.err, /메타데이터 2개가 아직 옮겨지지 않았거나 원본과 다르다/);
  const overwrite = /--recover 가 원본으로 바꿀 자리\(원본과 다르다\): (.+)$/gm;
  assert.deepEqual([...again.err.matchAll(overwrite)].map((m) => m[1]).sort(), ['.issue/129/issue.json', '.issue/129/plan.md']);
  const planned = f.run(['--dry-run']);
  assert.equal(planned.code, 0, planned.err);
  assert.deepEqual([...planned.err.matchAll(overwrite)].map((m) => m[1]).sort(), ['.issue/129/issue.json', '.issue/129/plan.md']);
  assert.equal(readFileSync(path.join(f.wt, '.issue/129/plan.md'), 'utf8'), '# PLAN\n');

  const recovered = f.run(['--recover']);
  assert.equal(recovered.code, 0, recovered.err);
  for (const name of ['issue.json', 'plan.md']) {
    assert.equal(readFileSync(path.join(f.wt, '.issue/129', name), 'utf8'), readFileSync(path.join(f.repo, '.issue/129', name), 'utf8'));
  }
  assert.deepEqual(readdirSync(path.join(f.wt, '.issue/129')).sort(), ['issue.json', 'plan.md']);
  assertCompletedOnce(f);
});

test('완료된 워크트리를 재사용할 때는 원본과 달라진 메타데이터를 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  assert.equal(f.run().code, 0);
  writeFileSync(path.join(f.wt, '.issue/129/issue.json'), 'worktree edit');
  writeFileSync(path.join(f.wt, '.issue/129/.note.samsara-copy'), 'user');
  const again = f.run();
  assert.equal(again.code, 0, again.err);
  assert.equal(readFileSync(path.join(f.wt, '.issue/129/issue.json'), 'utf8'), 'worktree edit');
  assert.equal(readFileSync(path.join(f.wt, '.issue/129/.note.samsara-copy'), 'utf8'), 'user');
});

// 권한 비트로 읽기·쓰기를 막는 시험은 root 와 Windows 에서 성립하지 않고, Windows 에는 mkfifo 가 없다.
const noPermissionBits = process.platform === 'win32' ? 'Windows 는 POSIX 권한 비트로 막지 않는다'
  : process.getuid?.() === 0 ? 'root 는 권한 검사를 받지 않는다' : false;
const noFifo = process.platform === 'win32' && 'Windows 에는 mkfifo 가 없다';

test('복사 도중 남은 임시 파일은 재조정이 남은 일로 세고 --recover 가 지운다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  mkdirSync(path.join(f.wt, '.issue/129'), { recursive: true });
  writeFileSync(path.join(f.wt, '.issue/129/issue.json'), readFileSync(path.join(f.repo, '.issue/129/issue.json')));
  writeFileSync(path.join(f.wt, '.issue/129/.gone.txt.samsara-copy'), 'partial');

  const again = f.run();
  assert.equal(again.code, 7, again.err);
  assert.deepEqual(recoveryLine(again.out), ['partially-executed', 'true', 'copy-issue-metadata']);
  assert.match(again.err, /--recover 가 지울 임시 파일: \.issue\/129\/\.gone\.txt\.samsara-copy$/m);
  const recovered = f.run(['--recover']);
  assert.equal(recovered.code, 0, recovered.err);
  assert.deepEqual(readdirSync(path.join(f.wt, '.issue/129')), ['issue.json']);
  assertCompletedOnce(f);
});

for (const [kind, prepare, outcome, skip] of [
  ['FIFO', (file) => assert.equal(spawnSync('mkfifo', [file]).status, 0), 'replaced', noFifo],
  ['읽을 수 없는 파일', (file) => { writeFileSync(file, 'x'); chmodSync(file, 0o000); }, 'replaced', noPermissionBits],
  ['폴더', (file) => mkdirSync(file), 'blocked', false],
]) {
  test(`워크트리 쪽 메타데이터 자리에 ${kind}가 있으면 완료로 보지 않고, 덮어쓸 파일로 보인 뒤 --recover 가 원본으로 바꾸거나 경로와 함께 보류한다`, { skip }, (t) => {
    const f = fixture(t);
    f.run([], { name: 'after-add' });
    const dir = path.join(f.wt, '.issue/129');
    mkdirSync(dir, { recursive: true });
    prepare(path.join(dir, 'issue.json'));

    const again = f.run();
    assert.equal(again.code, 7, again.err);
    assert.deepEqual(recoveryLine(again.out), ['partially-executed', 'true', 'copy-issue-metadata']);
    assert.match(again.err, outcome === 'replaced'
      ? /--recover 가 원본으로 바꿀 자리\(원본과 다르다\): \.issue\/129\/issue\.json$/m
      : /파일과 폴더가 엇갈려 --recover 로 바꿀 수 없다\. 직접 치운다: \.issue\/129\/issue\.json$/m);

    const recovered = f.run(['--recover']);
    if (outcome === 'replaced') {
      assert.equal(recovered.code, 0, recovered.err);
      assert.equal(readFileSync(path.join(dir, 'issue.json'), 'utf8'), readFileSync(path.join(f.repo, '.issue/129/issue.json'), 'utf8'));
      assertCompletedOnce(f);
    } else {
      assert.equal(recovered.code, 7, recovered.err);
      assert.ok(recovered.err.includes(`이슈 메타데이터를 옮기지 못했다(파일 자리에 폴더가 있다): ${path.join(dir, 'issue.json')}`), recovered.err);
      assert.doesNotMatch(recovered.err, /\n\s+at /);
      assert.deepEqual(readdirSync(dir), ['issue.json']);
    }
  });
}

test('워크트리 쪽 .issue/<n> 자리가 폴더가 아니면 완료로 보지 않고, 치울 자리로 보인 뒤 --recover 가 그 경로와 함께 보류한다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  const blocker = path.join(f.wt, '.issue/129');
  mkdirSync(path.dirname(blocker), { recursive: true });
  writeFileSync(blocker, 'not a folder');

  const again = f.run();
  assert.equal(again.code, 7, again.err);
  assert.deepEqual(recoveryLine(again.out), ['partially-executed', 'true', 'copy-issue-metadata']);
  assert.match(again.err, /파일과 폴더가 엇갈려 --recover 로 바꿀 수 없다\. 직접 치운다: \.issue\/129$/m);
  const held = f.run(['--recover']);
  assert.equal(held.code, 7, held.err);
  assert.ok(held.err.includes(`이슈 메타데이터를 옮기지 못했다(폴더 자리에 다른 것이 있다): ${blocker}`), held.err);
  assert.doesNotMatch(held.err, /\n\s+at /);

  rmSync(blocker);
  const recovered = f.run(['--recover']);
  assert.equal(recovered.code, 0, recovered.err);
  assertCompletedOnce(f);
});

test('원본이 심볼릭 링크인데 워크트리 쪽 같은 자리가 다른 것이면 완료로 보지 않고 --recover 가 링크로 바꾼다', { skip: noFifo }, (t) => {
  const f = fixture(t);
  symlinkSync('issue.json', path.join(f.repo, '.issue/129/link'));
  f.run([], { name: 'after-add' });
  const dir = path.join(f.wt, '.issue/129');
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync('mkfifo', [path.join(dir, 'link')]).status, 0);

  const again = f.run();
  assert.equal(again.code, 7, again.err);
  assert.match(again.err, /--recover 가 원본으로 바꿀 자리\(원본과 다르다\): \.issue\/129\/link$/m);
  const recovered = f.run(['--recover']);
  assert.equal(recovered.code, 0, recovered.err);
  assert.equal(readlinkSync(path.join(dir, 'link')), 'issue.json');
  assertCompletedOnce(f);
});

for (const [kind, where, prepare, reason] of [
  ['쓸 수 없는 메타데이터 폴더', 'worktree .issue 폴더', (f) => {
    const dir = path.join(f.wt, '.issue');
    mkdirSync(dir);
    chmodSync(dir, 0o500);
    return { blocked: dir, cause: path.join(dir, '129') };
  }, 'EACCES'],
  ['읽을 수 없는 메타데이터 폴더', 'worktree .issue/129 폴더', (f) => {
    const dir = path.join(f.wt, '.issue/129');
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o000);
    return { blocked: dir, cause: dir };
  }, 'EACCES'],
  ['쓸 수 없는 메타데이터 폴더', 'worktree .issue/129 폴더', (f) => {
    const dir = path.join(f.wt, '.issue/129');
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o500);
    return { blocked: dir, cause: `${path.join(f.repo, '.issue/129/issue.json')} → ${path.join(dir, 'issue.json')}` };
  }, 'EACCES'],
]) {
  test(`워크트리 쪽 ${kind}(${where})로 복사가 막히면 스택 없이 원인 경로와 함께 보류하고, 임시 파일을 남기지 않는다`, { skip: noPermissionBits }, (t) => {
    const f = fixture(t);
    f.run([], { name: 'after-add' });
    const { blocked, cause } = prepare(f);
    const restore = () => chmodSync(blocked, 0o700);
    try {
      const r = f.run(['--recover']);
      assert.equal(r.code, 7, r.err);
      assert.ok(r.err.includes(`이슈 메타데이터를 옮기지 못했다(${reason}): ${cause}`), r.err);
      assert.doesNotMatch(r.err, /\n\s+at /);
      assert.match(r.out, /^RECOVERY_HOLD=1$/m);
      assert.deepEqual(f.records().map((record) => [record.status, record.errorCode]), [['recovery-required', 'METADATA_COPY_FAILED']]);

      restore();
      assert.ok(!readdirSync(blocked, { recursive: true }).some((name) => name.endsWith('.samsara-copy')));
      const recovered = f.run(['--recover']);
      assert.equal(recovered.code, 0, recovered.err);
      assertCompletedOnce(f);
    } finally {
      restore();
    }
  });
}

for (const [kind, prepare, reason, skip] of [
  ['읽을 수 없는 파일', (file) => { writeFileSync(file, 'secret'); chmodSync(file, 0o000); }, 'EACCES', noPermissionBits],
  ['읽을 수 없는 폴더', (file) => { mkdirSync(file); chmodSync(file, 0o000); }, 'EACCES', noPermissionBits],
  ['FIFO 파일', (file) => assert.equal(spawnSync('mkfifo', [file]).status, 0), '일반 파일이 아니다', noFifo],
]) {
  test(`메타데이터에 ${kind}이 있으면 스택 없이 그 경로와 함께 보류하고, 고친 뒤 --recover 로 끝난다`, { skip }, (t) => {
    const f = fixture(t);
    const file = path.join(f.repo, '.issue/129/blocker');
    prepare(file);
    const restore = () => existsSync(file) && chmodSync(file, 0o700);
    try {
      const r = f.run();
      assert.equal(r.code, 7, r.err);
      assert.ok(r.err.includes(`이슈 메타데이터를 옮기지 못했다(${reason}): ${file}`), r.err);
      assert.doesNotMatch(r.err, /\n\s+at /);
      assert.match(r.out, /^RECOVERY_HOLD=1$/m);
      assert.equal(f.records()[0].status, 'recovery-required');
      assert.equal(f.records()[0].errorCode, 'METADATA_COPY_FAILED');

      if (kind === '읽을 수 없는 폴더') {
        const planned = f.run(['--dry-run']);
        assert.ok(planned.err.includes(`읽을 수 없어 --recover 가 보류할 폴더. 권한을 고친다: ${file}`), planned.err);
      }
      restore();
      rmSync(file, { recursive: true, force: true });
      const recovered = f.run(['--recover']);
      assert.equal(recovered.code, 0, recovered.err);
      assertCompletedOnce(f);
    } finally {
      restore();
    }
  });
}

test('완성된 워크트리에 interrupted(PROCESS_EXITED) 기록이 남아 있으면 completed 로 닫고 그대로 재사용한다', (t) => {
  const f = fixture(t);
  assert.equal(f.run().code, 0);
  for (const r of f.records()) rmSync(path.join(journalDir(f.repo), `${r.operationId}.json`));
  let op = beginOperation({
    cwd: f.repo, operationType: 'worktree-create', idempotencyKey: `worktree-create:129:${BRANCH}`,
    issueId: 129, provider: 'native', branch: BRANCH, worktreePath: f.wt, creationMode: 'new-branch',
  });
  op = transition(op, 'prepared');
  op = transition(op, 'running', { expectedBaseSha: f.g('rev-parse', BRANCH) });
  transition(op, 'interrupted', { errorCode: 'PROCESS_EXITED' });

  const r = f.run();
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(recoveryLine(r.out), ['already-completed', 'false', 'none']);
  const [record] = f.records();
  assert.equal(record.status, 'completed');
  assert.equal(record.errorCode, 'RECONCILED');
  assertCompletedOnce(f);
});

test('dry-run 은 재조정 분류만 알리고 Journal 과 워크트리를 바꾸지 않는다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  const snapshot = () => readdirSync(journalDir(f.repo)).map((name) => readFileSync(path.join(journalDir(f.repo), name), 'utf8'));
  const before = snapshot();
  const r = f.run(['--dry-run']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(recoveryLine(r.out), ['partially-executed', 'true', 'copy-issue-metadata']);
  assert.match(r.out, /^RECOVERY_HOLD=1$/m);
  assert.deepEqual(snapshot(), before);
  assert.equal(existsSync(path.join(f.wt, '.issue')), false);
});

test('base --set 은 이미 같은 값이면 다시 쓰지 않고, 읽을 수 없는 설정은 덮지 않고 멈춘다', (t) => {
  const f = fixture(t);
  const settings = path.join(f.repo, '.issue/settings.json');
  const base = (...args) => sh(f.repo, process.execPath, [SCRIPT, 'base', ...args], f.env);
  writeFileSync(settings, '{"git":{"baseBranch":"main","detectedAt":"keep"}}');
  assert.equal(base('--set', 'main').code, 0);
  assert.equal(readFileSync(settings, 'utf8'), '{"git":{"baseBranch":"main","detectedAt":"keep"}}');

  writeFileSync(settings, '{"git":{"baseBr');
  const r = base('--set', 'main');
  assert.equal(r.code, 7, r.err);
  assert.match(r.out, /^RECOVERY=settings unknown-state retryable=false action=inspect$/m);
  assert.equal(readFileSync(settings, 'utf8'), '{"git":{"baseBr');

  const home = path.join(f.dir, 'home/.issue/settings.json');
  writeFileSync(home, '{"worktree":');
  assert.equal(base('--default', 'main').code, 7);
  assert.equal(readFileSync(home, 'utf8'), '{"worktree":');
});

test('기준 브랜치가 .issue 무시를 커밋하지 않아도 옮겨 온 메타데이터를 사용자 변경으로 보지 않는다', (t) => {
  const f = fixture(t, { ignoreCommitted: false });
  assert.equal(f.run().code, 0);
  assert.match(f.g('-C', f.wt, 'status', '--porcelain'), /\.issue/);
  for (const r of f.records()) rmSync(path.join(journalDir(f.repo), `${r.operationId}.json`));
  let op = beginOperation({
    cwd: f.repo, operationType: 'worktree-create', idempotencyKey: `worktree-create:129:${BRANCH}`,
    issueId: 129, provider: 'native', branch: BRANCH, worktreePath: f.wt, creationMode: 'new-branch',
  });
  op = transition(transition(op, 'prepared'), 'running', { expectedBaseSha: f.g('rev-parse', BRANCH) });

  const r = f.run();
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(recoveryLine(r.out), ['already-completed', 'false', 'none']);
  assertCompletedOnce(f);
});

test('직접 확인한 보류 기록은 --dismiss 로 닫고, Git 상태는 그대로 둔 채 다시 진행한다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-branch' });
  const moved = f.g('commit-tree', f.g('rev-parse', `${BRANCH}^{tree}`), '-p', BRANCH, '-m', 'mine');
  f.g('update-ref', `refs/heads/${BRANCH}`, moved);
  assert.equal(f.run().code, 7);
  const [held] = f.records();
  assert.equal(held.status, 'recovery-required');

  const r = f.run(['--dismiss', held.operationId]);
  assert.equal(r.code, 0, r.err);
  assert.equal(f.g('rev-parse', BRANCH), moved);
  assert.equal(f.attachedWorktrees(), 1);
  const byId = Object.fromEntries(f.records().map((rec) => [rec.operationId, rec]));
  assert.equal(byId[held.operationId].status, 'cancelled');
  assert.equal(byId[held.operationId].errorCode, 'DISMISSED');
});

test('확정할 수 없어 running 으로 남은 기록도 --dismiss 로 닫히고, 없는 기록은 거부한다', (t) => {
  const f = fixture(t);
  f.run([], { name: 'after-add' });
  const [running] = f.records();
  assert.equal(f.run(['--dismiss', 'no-such-operation']).code, 1);
  assert.equal(f.records()[0].status, 'running');

  const r = f.run(['--dismiss', running.operationId]);
  assert.equal(r.code, 0, r.err);
  const byId = Object.fromEntries(f.records().map((rec) => [rec.operationId, rec]));
  assert.deepEqual(byId[running.operationId].history.map((h) => h.status).slice(-2), ['recovery-required', 'cancelled']);
  assert.equal(f.attachedWorktrees(), 1);
  assert.equal(f.branches().length, 1);
});
